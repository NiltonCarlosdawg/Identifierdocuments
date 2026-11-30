import { useCallback, useEffect, useState } from "react";
import Scanner from "./Scanner";
import { refreshTrust, verifyLocal, type LocalVerification } from "./offline";

/**
 * docid.milvendas.ao/v#DID1:…  — página que o QR de autenticidade abre.
 * Lê o QR do endereço (depois do #, que o navegador não envia ao servidor), pergunta o estado à
 * API (POST /public/verify) e, se a pessoa quiser, compara um ficheiro: o SHA-256 é calculado
 * aqui, no navegador, e o ficheiro nunca é enviado.
 */
const API = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "https://didall.milvendas.ao";

type Status = "valid" | "no_document" | "superseded" | "revoked" | "invalid";
interface Verification {
  status: Status;
  identifier?: string;
  organization?: string;
  category?: string;
  issueDate?: string;
  version?: { number: number; registeredAt: string };
  revokedAt?: string;
  revokedReason?: string;
  supersededBy?: string;
  reissueRecommended?: boolean;
  file?: { match: true; version: number; registeredAt: string } | { match: false };
  checkedAt: string;
}

const STATUS: Record<Status, { title: string; text: string; tone: "ok" | "info" | "warn" | "bad" }> = {
  valid: { title: "Documento válido", text: "Este QR foi emitido pelo DocID para a organização indicada e o documento continua válido.", tone: "ok" },
  no_document: { title: "Identificador emitido", text: "O QR é autêntico, mas a organização ainda não registou o documento.", tone: "info" },
  superseded: { title: "Substituído por um documento mais recente", text: "O QR é autêntico, mas a organização indicou que este documento foi substituído.", tone: "warn" },
  revoked: { title: "Documento revogado", text: "O QR é autêntico, mas a organização anulou este documento. Não deve ser aceite.", tone: "bad" },
  invalid: { title: "Não é um QR válido do DocID", text: "O QR foi alterado, está danificado ou não foi emitido pelo DocID. Não aceite o documento sem confirmar com quem o emitiu.", tone: "bad" },
};

const TONE = {
  ok: "border-docid-secondary bg-docid-secondary/10 text-docid-secondary",
  info: "border-docid-primary bg-docid-primary/10 text-docid-primary",
  warn: "border-docid-tertiary bg-docid-tertiary/10 text-docid-tertiary",
  bad: "border-docid-error bg-docid-error/10 text-docid-error",
};

const fmtDate = (iso: string) => new Date(`${iso.length === 10 ? `${iso}T12:00:00` : iso}`).toLocaleDateString("pt-AO", { day: "numeric", month: "long", year: "numeric" });
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString("pt-AO", { dateStyle: "long", timeStyle: "short" });

async function sha256Hex(file: File): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function verify(qr: string, fileSha256?: string): Promise<Verification> {
  const res = await fetch(`${API}/public/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(fileSha256 ? { qr, fileSha256 } : { qr }),
  });
  if (res.status === 429) throw new Error("Demasiadas verificações seguidas. Tente daqui a um minuto.");
  if (!res.ok) throw new Error("O serviço de verificação não respondeu. Tente de novo.");
  return (await res.json()).data as Verification;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-docid-border py-3 last:border-0 sm:flex-row sm:justify-between sm:gap-4">
      <dt className="text-sm text-docid-muted">{label}</dt>
      <dd className="text-sm font-semibold text-docid-text sm:text-right">{children}</dd>
    </div>
  );
}

/** Resultado sem rede: só a assinatura e a lista de revogados guardada neste telemóvel. */
function OfflineCard({ v }: { v: LocalVerification }) {
  const r = v.result;
  const claims = "claims" in r ? r.claims : null;
  const view = r.status === "valid" ? { tone: "ok" as const, title: "Assinatura válida (sem internet)", text: "O QR foi emitido pelo DocID e não consta da lista de revogados guardada neste telemóvel." }
    : r.status === "revoked" ? { tone: "bad" as const, title: "Documento revogado", text: "Consta da lista de revogados guardada neste telemóvel. Não deve ser aceite." }
    : r.status === "compromised_key" ? { tone: "warn" as const, title: "Não confirmado sem internet", text: "A chave que assinou este QR foi comprometida. Ligue-se à internet para confirmar." }
    : r.status === "unknown_key" ? { tone: "warn" as const, title: v.hasTrust ? "Chave desconhecida neste telemóvel" : "Sem dados para verificar sem internet", text: "Abra esta página uma vez com internet para guardar as chaves do DocID, e volte a ler o QR." }
    : { tone: "bad" as const, title: STATUS.invalid.title, text: STATUS.invalid.text };
  return (
    <section aria-live="polite">
      <div className={`mb-4 rounded-xl border-2 p-5 ${TONE[view.tone]}`} data-testid="verify-status" data-status={`offline-${r.status}`}>
        <p className="text-xl font-bold">{view.title}</p>
        <p className="mt-1 text-sm text-docid-text">{view.text}</p>
        {r.status === "valid" && v.stale && (
          <p className="mt-2 text-sm font-semibold text-docid-text" data-testid="verify-stale">A lista de revogados guardada tem mais de 7 dias: confirme com internet antes de aceitar.</p>
        )}
        {r.status === "valid" && <p className="mt-2 text-sm text-docid-text">Sem internet não se vê se foi substituído nem a versão actual.</p>}
      </div>
      {claims && r.status !== "unknown_key" && (
        <dl className="mb-4 rounded-xl border border-docid-border bg-docid-surface px-5">
          <Row label="Identificador"><span className="font-mono">{claims.identifier}</span></Row>
          <Row label="Emitido por">{claims.orgName}</Row>
          <Row label="Tipo de documento">{claims.category}</Row>
          <Row label="Data de emissão">{fmtDate(claims.issueDate)}</Row>
          {claims.title && <Row label="Título">{claims.title}</Row>}
        </dl>
      )}
    </section>
  );
}

export default function VerifyPage() {
  // O QR vem codificado no endereço ("%25", "%20"). Um endereço estragado não pode deixar a
  // página em branco: segue tal como está e a API responde "não é um QR válido".
  const [qr, setQr] = useState(() => {
    const raw = window.location.hash.replace(/^#/, "");
    try { return decodeURIComponent(raw); } catch { return raw; }
  });
  const [result, setResult] = useState<Verification | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(Boolean(qr));
  const [fileBusy, setFileBusy] = useState(false);
  const [fileName, setFileName] = useState("");
  const [offline, setOffline] = useState<LocalVerification | null>(null);
  const [scanning, setScanning] = useState(false);
  const [install, setInstall] = useState<any>(null);

  // Chaves e revogados guardados para verificar sem rede; o Android oferece instalar a página.
  useEffect(() => {
    void refreshTrust();
    const onPrompt = (e: Event) => { e.preventDefault(); setInstall(e); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  // QR lido na página: verifica sem recarregar e deixa o endereço com o QR (para partilhar).
  const onScan = useCallback((text: string) => {
    setScanning(false);
    const hash = text.indexOf("#");
    const value = hash >= 0 ? (() => { try { return decodeURIComponent(text.slice(hash + 1)); } catch { return text.slice(hash + 1); } })() : text;
    history.replaceState(null, "", `/v/#${encodeURIComponent(value).replace(/%3A/gi, ":")}`);
    setResult(null); setOffline(null); setError(""); setLoading(true); setQr(value);
  }, []);

  // Outro QR lido com esta página já aberta muda só o que vem depois do #, e o navegador não
  // recarrega: sem isto ficava à vista o resultado do QR anterior.
  useEffect(() => {
    const onHash = () => window.location.reload();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!qr) return;
    verify(qr)
      .then(setResult)
      // Sem rede (ou a API não responde): verifica aqui, com o que está guardado.
      .catch(async (e) => {
        if (e instanceof TypeError || !navigator.onLine) setOffline(await verifyLocal(qr));
        else setError(e.message);
      })
      .finally(() => setLoading(false));
  }, [qr]);

  const compareFile = async (file: File | undefined) => {
    if (!file) return;
    setFileBusy(true); setFileName(file.name); setError("");
    try { setResult(await verify(qr, await sha256Hex(file))); }
    catch (e: any) { setError(e.message); }
    finally { setFileBusy(false); }
  };

  const s = result ? STATUS[result.status] : null;
  return (
    <main className="min-h-screen bg-docid-bg px-4 py-8 text-docid-text">
      <div className="mx-auto max-w-xl">
        <a href="/" className="mb-6 inline-block text-lg font-bold tracking-tight text-docid-text">DocID</a>
        <h1 className="mb-1 text-2xl font-bold">Verificar documento</h1>
        <p className="mb-6 text-sm text-docid-muted">Confirmação de autenticidade do QR impresso ou incluído no documento.</p>

        {scanning && <Scanner onResult={onScan} onClose={() => setScanning(false)} />}
        <div className="mb-4 flex flex-wrap gap-2">
          <button onClick={() => setScanning(true)} className="rounded-lg bg-docid-text px-4 py-2 text-sm font-semibold text-white" data-testid="scan-button">
            {qr ? "Ler outro QR" : "Ler QR com a câmara"}
          </button>
          {install && (
            <button onClick={async () => { install.prompt(); await install.userChoice.catch(() => null); setInstall(null); }}
              className="rounded-lg border border-docid-border px-4 py-2 text-sm font-semibold" data-testid="install-button">Instalar no telemóvel</button>
          )}
        </div>

        {!qr && (
          <div className="rounded-xl border border-docid-border bg-docid-surface p-5 text-sm">
            <p className="font-semibold">Para verificar um documento, leia o QR com a câmara do telemóvel.</p>
            <p className="mt-2 text-docid-muted">A câmara abre esta página com os dados do QR. Os documentos com QR do DocID têm, junto ao código, o identificador e o endereço docid.milvendas.ao/v.</p>
          </div>
        )}

        {loading && <p className="rounded-xl border border-docid-border bg-docid-surface p-5 text-sm" role="status">A verificar…</p>}
        {error && <p className="mb-4 rounded-xl border border-docid-error bg-docid-error/10 p-4 text-sm text-docid-error" role="alert">{error}</p>}

        {offline && !result && <OfflineCard v={offline} />}

        {result && s && (
          <section aria-live="polite">
            <div className={`mb-4 rounded-xl border-2 p-5 ${TONE[s.tone]}`} data-testid="verify-status" data-status={result.status}>
              <p className="text-xl font-bold">{s.title}</p>
              <p className="mt-1 text-sm text-docid-text">{s.text}</p>
              {result.reissueRecommended && <p className="mt-2 text-sm text-docid-text">Por segurança, a organização deve reemitir este QR. Peça-lhe um novo.</p>}
            </div>

            {result.status !== "invalid" && (
              <dl className="mb-4 rounded-xl border border-docid-border bg-docid-surface px-5">
                <Row label="Identificador"><span className="font-mono">{result.identifier}</span></Row>
                <Row label="Emitido por">{result.organization}</Row>
                <Row label="Tipo de documento">{result.category}</Row>
                {result.issueDate && <Row label="Data de emissão">{fmtDate(result.issueDate)}</Row>}
                {result.version && <Row label="Versão actual">{`Versão ${result.version.number}, registada a ${fmtDate(result.version.registeredAt)}`}</Row>}
                {result.revokedAt && <Row label="Revogado em">{fmtDate(result.revokedAt)}</Row>}
                {result.revokedReason && <Row label="Motivo">{result.revokedReason}</Row>}
                {result.supersededBy && <Row label="Substituído por"><span className="font-mono">{result.supersededBy}</span></Row>}
                <Row label="Verificado em">{fmtDateTime(result.checkedAt)}</Row>
              </dl>
            )}

            {result.status !== "invalid" && (
              <div className="rounded-xl border border-docid-border bg-docid-surface p-5">
                <p className="text-sm font-semibold">Recebeu o documento em ficheiro?</p>
                <p className="mt-1 text-sm text-docid-muted">Escolha o ficheiro para confirmar que é igual ao que a organização registou. O ficheiro não sai do seu aparelho: só a impressão digital (SHA-256) é comparada.</p>
                <label className="mt-3 inline-flex cursor-pointer items-center rounded-lg border border-docid-border px-4 py-2 text-sm font-semibold hover:bg-docid-surface-low">
                  <input type="file" className="sr-only" onChange={(e) => compareFile(e.target.files?.[0])} data-testid="verify-file" />
                  {fileBusy ? "A comparar…" : "Escolher ficheiro"}
                </label>
                {result.file && !fileBusy && (
                  <p className={`mt-3 text-sm font-semibold ${result.file.match ? "text-docid-secondary" : "text-docid-error"}`} data-testid="verify-file-result">
                    {result.file.match
                      ? `${fileName}: é a versão ${result.file.version}, registada a ${fmtDate(result.file.registeredAt)}.`
                      : `${fileName}: não corresponde a nenhuma versão registada deste documento. Pode ter sido alterado.`}
                  </p>
                )}
              </div>
            )}
          </section>
        )}

        <p className="mt-8 text-xs text-docid-muted">
          Depois da primeira visita, esta página funciona sem internet: confirma a assinatura do QR e a lista de documentos revogados guardada no telemóvel.
          No iPhone, para a ter no ecrã principal: Partilhar → Adicionar ao ecrã principal.
        </p>
        <p className="mt-2 text-xs text-docid-muted">
          Esta página só mostra o estado do documento, a organização, o tipo e as datas. O conteúdo nunca é mostrado.
          A verificação não substitui uma assinatura electrónica qualificada.
        </p>
      </div>
    </main>
  );
}
