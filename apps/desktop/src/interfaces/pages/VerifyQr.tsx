import { useEffect, useRef, useState } from "react";
import { extractQrText, revocationsStale, REVOCATIONS_MAX_AGE_DAYS, verifyOffline, type OfflineResult } from "@verano/qr-verify";
import { api } from "../../infrastructure/di/container";
import { loadTrust, refreshTrust, type TrustStore } from "../../infrastructure/qr/qrTrust";
import { readQrFromFile } from "../../shared/qrImage";
import { PageHeader } from "../components/docid-ui";
import { AlertTriangle, FileSearch, HelpCircle, Info, ShieldAlert, ShieldCheck, WifiOff, type LucideIcon } from "lucide-react";

/** Estado atual pela API (POST /public/verify): só com rede. */
interface Online {
  status: "valid" | "no_document" | "superseded" | "revoked" | "invalid";
  organization?: string; category?: string;
  version?: { number: number; registeredAt: string };
  revokedAt?: string; revokedReason?: string; supersededBy?: string; reissueRecommended?: boolean;
}

const fmt = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("pt-AO", { day: "numeric", month: "long", year: "numeric" });

type Tone = { cls: string; icon: LucideIcon };
const ok: Tone = { cls: "border-docid-secondary bg-docid-secondary/10 text-docid-secondary", icon: ShieldCheck };
const bad: Tone = { cls: "border-docid-error bg-docid-error/10 text-docid-error", icon: ShieldAlert };
const warn: Tone = { cls: "border-docid-tertiary bg-docid-tertiary/10 text-docid-tertiary", icon: AlertTriangle };
const info: Tone = { cls: "border-docid-primary bg-docid-primary/10 text-docid-link", icon: Info };
const neutral: Tone = { cls: "border-docid-border bg-docid-surface text-docid-text", icon: HelpCircle };

function isAgtQr(input: string): boolean {
  const t = input.toLowerCase();
  return t.includes("minfin.gov.ao") || t.includes("agt.gov") || t.includes("quiosqueagt") || t.includes("consultar-fe") || t.includes("facturacao-eletronica");
}

function headline(off: OfflineResult, on: Online | null, input: string): { tone: Tone; title: string; text: string } {
  // QR da AGT (factura certificada): não é do DocID e não se verifica aqui.
  if (isAgtQr(input) && !extractQrText(input)) return { tone: info, title: "Este é um QR da AGT, não do DocID", text: "O DocID não verifica facturas certificadas pela AGT. Confirme a factura no portal da AGT ou no software de facturação que a emitiu. O DocID arquiva documentos; não substitui o código digital da AGT." };
  // Texto que nem tem o formato do DocID (outro QR, uma ligação qualquer): não é uma falsificação, é engano.
  if (off.status === "invalid" && !extractQrText(input)) return { tone: neutral, title: "Isto não é um QR do DocID", text: "O texto lido não tem o formato dos QR do DocID. Confirme que leu o QR de autenticidade do documento (a ligação começa por docid.milvendas.ao/v)." };
  if (on) {
    if (on.status === "invalid") return { tone: bad, title: "Não é um QR válido do DocID", text: "O QR não está registado ou foi alterado. Não aceite o documento sem confirmar com quem o emitiu." };
    if (on.status === "revoked") return { tone: bad, title: "Documento revogado", text: "A organização anulou este documento." };
    if (on.status === "superseded") return { tone: warn, title: "Substituído por um documento mais recente", text: `A organização indicou que foi substituído${on.supersededBy ? ` por ${on.supersededBy}` : ""}.` };
    if (on.status === "no_document") return { tone: info, title: "Identificador emitido", text: "O QR é autêntico, mas ainda não há documento registado." };
    return { tone: ok, title: "Documento válido", text: "Confirmado com o servidor: o documento continua válido." };
  }
  if (off.status === "valid") return { tone: ok, title: "Assinatura válida (sem rede)", text: "O QR foi emitido pelo DocID e não consta da lista de revogados guardada neste computador." };
  if (off.status === "revoked") return { tone: bad, title: "Documento revogado", text: "Consta da lista de revogados guardada neste computador." };
  if (off.status === "compromised_key") return { tone: warn, title: "Não confirmado sem rede", text: "A chave que assinou este QR foi comprometida. Ligue-se à internet para confirmar." };
  if (off.status === "unknown_key") return { tone: warn, title: "Chave desconhecida neste computador", text: "Ligue-se à internet uma vez para atualizar as chaves e volte a verificar." };
  return { tone: bad, title: "Não é um QR válido do DocID", text: "O QR foi alterado, está danificado ou não foi emitido pelo DocID." };
}

export default function VerifyQr() {
  const [trust, setTrust] = useState<TrustStore | null>(() => loadTrust());
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [off, setOff] = useState<OfflineResult | null>(null);
  const [on, setOn] = useState<Online | null>(null);
  const [checked, setChecked] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { refreshTrust().then(setTrust); }, []);

  const verify = async (input: string) => {
    setBusy(true); setError(""); setOff(null); setOn(null); setChecked(input);
    try {
      const store = (await refreshTrust()) ?? trust;
      setTrust(store);
      const local = await verifyOffline(input, { keys: store?.keys ?? [], revoked: store?.revoked ?? [], revocationsAsOf: store?.revocationsAsOf ?? null });
      setOff(local);
      if (local.status !== "invalid") {
        try { setOn((await api.post<{ data: Online }>("/public/verify", { qr: input })).data); } catch { /* sem rede: fica a verificação local */ }
      }
    } catch (e: any) {
      setError(e?.message || "Não foi possível verificar.");
    } finally { setBusy(false); }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setError(""); setOff(null); setOn(null);
    try {
      const found = await readQrFromFile(file);
      if (!found) { setError(`Não encontrei nenhum QR em ${file.name}. Tente uma imagem mais nítida.`); setBusy(false); return; }
      setText(found);
      await verify(found);
    } catch (e: any) {
      setError(e?.message || "Não foi possível ler o ficheiro."); setBusy(false);
    } finally { if (fileRef.current) fileRef.current.value = ""; }
  };

  const claims = off && "claims" in off ? off.claims : null;
  const h = off ? headline(off, on, checked) : null;
  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader title="Verificar QR" description="Confirme se um documento com QR do DocID é autêntico. Funciona sem internet." />
      <div className="docid-panel space-y-4 p-6">
        <div>
          <label className="mb-1.5 block text-xs font-semibold text-docid-muted">Ligação ou texto do QR</label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input value={text} onChange={e => setText(e.target.value)} className="docid-input w-full font-mono text-xs" placeholder="https://docid.milvendas.ao/v#DID1:…" data-testid="verify-input" />
            <button onClick={() => verify(text)} disabled={busy || !text.trim()} className="docid-button-primary" data-testid="verify-run"><ShieldCheck className="h-4 w-4" /> Verificar</button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <input ref={fileRef} type="file" accept="image/*,application/pdf" className="hidden" onChange={e => onFile(e.target.files?.[0])} data-testid="verify-file" />
          <button onClick={() => fileRef.current?.click()} disabled={busy} className="docid-button-secondary"><FileSearch className="h-4 w-4" /> Ler QR de uma imagem ou PDF</button>
          <span className="text-xs text-docid-muted">
            {trust ? `Chaves atualizadas a ${fmt(trust.fetchedAt)}.` : <><WifiOff className="mr-1 inline h-3 w-3" />Sem chaves guardadas: ligue-se à internet uma vez.</>}
          </span>
        </div>
        {busy && <p className="text-sm text-docid-muted" role="status">A verificar…</p>}
        {error && <p className="text-sm text-docid-error" role="alert">{error}</p>}
      </div>

      {h && off && (
        <div className="space-y-3" data-testid="verify-result" data-offline={off.status} data-online={on?.status ?? ""}>
          <div className={`flex gap-4 rounded-xl border-2 p-5 ${h.tone.cls}`} role="status">
            <h.tone.icon className="h-10 w-10 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
            <p className="text-lg font-bold">{h.title}</p>
            <p className="mt-1 text-sm text-docid-text">{h.text}</p>
            {on?.reissueRecommended && <p className="mt-1 text-sm text-docid-text">Por segurança, a organização deve reemitir este QR.</p>}
            {!on && off.status === "valid" && revocationsStale(off.revocationsAsOf) && (
              <p className="mt-2 text-sm font-semibold text-docid-tertiary" data-testid="verify-stale">
                A lista de documentos revogados guardada neste computador tem mais de {REVOCATIONS_MAX_AGE_DAYS} dias. Um documento revogado depois disso continua a parecer válido: confirme com rede antes de aceitar.
              </p>
            )}
            </div>
          </div>
          {claims && (on?.status !== "invalid") && (
            <dl className="docid-panel grid grid-cols-2 gap-x-4 gap-y-3 p-5 text-sm">
              <div><dt className="text-xs text-docid-muted">Identificador</dt><dd className="font-mono font-semibold">{claims.identifier}</dd></div>
              <div><dt className="text-xs text-docid-muted">Emitido por</dt><dd className="font-semibold">{claims.orgName}</dd></div>
              <div><dt className="text-xs text-docid-muted">Tipo</dt><dd className="font-semibold">{on?.category ?? claims.category}</dd></div>
              <div><dt className="text-xs text-docid-muted">Data de emissão</dt><dd className="font-semibold">{fmt(claims.issueDate)}</dd></div>
              {claims.title && <div className="col-span-2"><dt className="text-xs text-docid-muted">Título</dt><dd className="font-semibold">{claims.title}</dd></div>}
              {on?.version && <div><dt className="text-xs text-docid-muted">Versão atual</dt><dd className="font-semibold">{`Versão ${on.version.number}, ${fmt(on.version.registeredAt)}`}</dd></div>}
              {on?.revokedAt && <div><dt className="text-xs text-docid-muted">Revogado em</dt><dd className="font-semibold">{fmt(on.revokedAt)}</dd></div>}
              {on?.revokedReason && <div className="col-span-2"><dt className="text-xs text-docid-muted">Motivo</dt><dd className="font-semibold">{on.revokedReason}</dd></div>}
              {!on && "revocationsAsOf" in off && off.revocationsAsOf && (
                <div className="col-span-2"><dt className="text-xs text-docid-muted">Sem rede</dt><dd>Lista de revogados de {fmt(off.revocationsAsOf)}. A versão atual e as substituições só se vêem com rede.</dd></div>
              )}
            </dl>
          )}
        </div>
      )}
    </div>
  );
}
