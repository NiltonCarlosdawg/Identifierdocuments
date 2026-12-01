import { useEffect, useState } from "react";
import { askConfirm } from "./docid-ui";
import QRCode from "qrcode";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { useAuthStore } from "../stores/authStore";
import { Ban, Copy, Download, Printer, QrCode, RefreshCw, Replace } from "lucide-react";

/** Resposta de POST /identifiers/:identifier/qr (API, qr-issue.service). */
interface QrView { identifier: string; payload: string; url: string; kid: string; issuedAt: string; reissued: boolean }

/** Correção de erros M: aguenta papel amarrotado ou um pouco sujo sem aumentar muito o QR. */
const QR_OPTS = { errorCorrectionLevel: "M" as const, margin: 2 };

function download(href: string, filename: string) {
  const a = document.createElement("a");
  a.href = href; a.download = filename; a.click();
}

/** Etiqueta para imprimir: o QR com o identificador por baixo, com 3 cm de lado. */
function printLabel(svg: string, identifier: string) {
  const frame = document.createElement("iframe");
  frame.style.position = "fixed"; frame.style.width = "0"; frame.style.height = "0"; frame.style.border = "0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${identifier}</title><style>
    @page { margin: 10mm; } body { margin: 0; font-family: Arial, sans-serif; }
    .label { width: 34mm; text-align: center; } .label svg { width: 30mm; height: 30mm; }
    .id { font: 600 7pt ui-monospace, Consolas, monospace; margin-top: 1mm; word-break: break-all; }
    .hint { font-size: 5.5pt; color: #444; margin-top: 0.5mm; }
  </style></head><body><div class="label">${svg}<div class="id">${identifier.replace(/[<>&]/g, "")}</div>
  <div class="hint">Verificar em docid.milvendas.ao/v</div></div></body></html>`);
  doc.close();
  frame.contentWindow!.focus();
  setTimeout(() => { frame.contentWindow!.print(); setTimeout(() => frame.remove(), 1000); }, 100);
}

/**
 * QR de autenticidade de um identificador: emite-o na primeira vez (precisa de rede: a chave de
 * assinatura nunca sai do servidor) e permite copiar, descarregar, imprimir e, ao administrador,
 * reemitir.
 */
/**
 * Revogar e indicar o substituto (só administradores). Quem ler o QR passa a ver "revogado" ou
 * "substituído por …". Revogar é definitivo.
 */
function QrAdminActions({ identifier, onDone }: { identifier: string; onDone: (msg: string) => void }) {
  const [mode, setMode] = useState<"" | "revoke" | "supersede">("");
  const [reason, setReason] = useState("");
  const [reasonPublic, setReasonPublic] = useState(false);
  const [by, setBy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async () => {
    setBusy(true); setError("");
    try {
      if (mode === "revoke") {
        await api.post(`/identifiers/${encodeURIComponent(identifier)}/revoke`, { reason: reason.trim(), reasonPublic });
        onDone("Documento revogado. Quem ler o QR passa a ver \"revogado\".");
      } else {
        await api.post(`/identifiers/${encodeURIComponent(identifier)}/supersede`, { by: by.trim() || null });
        onDone(by.trim() ? `Indicado como substituído por ${by.trim()}.` : "Indicação de substituição retirada.");
      }
      setMode("");
    } catch (err: any) { setError(mapError(err, "Não foi possível guardar.")); } finally { setBusy(false); }
  };
  if (!mode) return (
    <div className="mt-3 flex flex-wrap gap-2 border-t border-docid-border pt-3">
      <button onClick={() => setMode("supersede")} className="docid-button-secondary"><Replace className="h-4 w-4" /> Indicar substituto</button>
      <button onClick={() => setMode("revoke")} className="docid-button-secondary text-docid-error" data-testid="qr-revoke"><Ban className="h-4 w-4" /> Revogar</button>
    </div>
  );
  return (
    <div className="mt-3 space-y-2 border-t border-docid-border pt-3">
      {mode === "revoke" ? (<>
        <p className="text-xs font-semibold text-docid-error">Revogar é definitivo: quem ler o QR passa a ver "revogado".</p>
        <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} className="docid-input w-full" placeholder="Motivo (fica na auditoria)" maxLength={500} />
        <label className="flex items-center gap-2 text-xs text-docid-muted"><input type="checkbox" checked={reasonPublic} onChange={e => setReasonPublic(e.target.checked)} /> Mostrar o motivo a quem verificar o QR</label>
      </>) : (<>
        <p className="text-xs text-docid-muted">Identificador do documento que substitui este. Deixe vazio para retirar a indicação.</p>
        <input value={by} onChange={e => setBy(e.target.value.toUpperCase())} className="docid-input w-full font-mono" placeholder="VL-FAT-2027-0115-012" maxLength={64} />
      </>)}
      {error && <p className="text-xs text-docid-error">{error}</p>}
      <div className="flex gap-2">
        <button onClick={() => setMode("")} className="docid-button-secondary">Voltar</button>
        <button onClick={send} disabled={busy || (mode === "revoke" && reason.trim().length < 3)} className="docid-button-primary">{busy ? "A guardar…" : mode === "revoke" ? "Confirmar revogação" : "Guardar"}</button>
      </div>
    </div>
  );
}

export function QrAuthenticity({ identifier, disabledReason }: { identifier: string; disabledReason?: string }) {
  const isAdmin = useAuthStore(s => s.user?.roles?.includes("ORG_ADMIN") ?? false);
  const [qr, setQr] = useState<QrView | null>(null);
  const [svg, setSvg] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let alive = true;
    if (!qr) { setSvg(""); return; }
    QRCode.toString(qr.url, { ...QR_OPTS, type: "svg" }).then(s => { if (alive) setSvg(s); });
    return () => { alive = false; };
  }, [qr]);

  const load = async (reissue = false) => {
    if (reissue && !(await askConfirm({ title: "Reemitir o QR?", message: "O QR atual continua válido (pode já estar impresso), mas a partir de agora passa a ser mostrado o novo.", confirmLabel: "Reemitir QR" }))) return;
    setBusy(reissue ? "reissue" : "load"); setError("");
    try {
      const path = `/identifiers/${encodeURIComponent(identifier)}/qr${reissue ? "/reissue" : ""}`;
      const res = await api.post<{ data: QrView }>(path, {});
      setQr(res.data);
    } catch (err: any) {
      const code = err?.code ?? err?.body?.error?.code;
      setError(code === "QR_DISABLED"
        ? "O QR de autenticidade ainda não está ativo neste servidor."
        : mapError(err, "Não foi possível obter o QR. É preciso estar ligado à internet."));
    } finally { setBusy(""); }
  };

  const copyLink = async () => {
    if (!qr) return;
    await navigator.clipboard.writeText(qr.url);
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  };

  const downloadPng = async () => {
    if (!qr) return;
    download(await QRCode.toDataURL(qr.url, { ...QR_OPTS, width: 600 }), `${identifier}-qr.png`);
  };

  const downloadSvg = () => {
    if (!svg) return;
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    download(url, `${identifier}-qr.svg`);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return (
    <div className="rounded-lg border border-docid-border bg-docid-surface-low p-4" data-testid="qr-authenticity">
      <div className="mb-2 flex items-center gap-2">
        <QrCode className="h-4 w-4 text-docid-primary-soft" />
        <p className="text-sm font-semibold text-docid-text">QR de autenticidade</p>
      </div>
      {!qr && (
        <>
          <p className="mb-3 text-xs text-docid-muted">
            Qualquer pessoa confirma com o telemóvel que este documento foi emitido pela sua organização, e se continua válido. O QR não mostra o conteúdo.
          </p>
          {disabledReason
            ? <p className="text-xs text-docid-muted">{disabledReason}</p>
            : <button onClick={() => load()} disabled={!!busy} className="docid-button-secondary" data-testid="qr-load">
                <QrCode className="h-4 w-4" /> {busy ? "A preparar…" : "Mostrar QR"}
              </button>}
        </>
      )}
      {error && <p className="mt-2 text-xs text-docid-error">{error}</p>}
      {notice && <p className="mt-2 text-xs text-docid-secondary">{notice}</p>}
      {qr && (
        <div className="flex flex-wrap items-start gap-4">
          <div className="rounded-md bg-white p-1" style={{ width: 148, height: 148 }}
            aria-label={`QR de autenticidade de ${identifier}`} data-testid="qr-image"
            dangerouslySetInnerHTML={{ __html: svg }} />
          <div className="min-w-[200px] flex-1 space-y-2">
            <p className="font-mono text-xs text-docid-text">{qr.identifier}</p>
            <p className="text-xs text-docid-muted">Emitido em {new Date(qr.issuedAt).toLocaleString("pt-AO")}. Imprima-o com pelo menos 2,5 cm de lado.</p>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => printLabel(svg, qr.identifier)} disabled={!svg} className="docid-button-secondary"><Printer className="h-4 w-4" /> Imprimir etiqueta</button>
              <button onClick={downloadPng} className="docid-button-secondary"><Download className="h-4 w-4" /> PNG</button>
              <button onClick={downloadSvg} disabled={!svg} className="docid-button-secondary"><Download className="h-4 w-4" /> SVG</button>
              <button onClick={copyLink} className="docid-button-secondary"><Copy className="h-4 w-4" /> {copied ? "Copiado" : "Copiar ligação"}</button>
              {isAdmin && <button onClick={() => load(true)} disabled={!!busy} className="docid-button-secondary" title="Ex.: chave de assinatura comprometida"><RefreshCw className="h-4 w-4" /> {busy === "reissue" ? "A reemitir…" : "Reemitir"}</button>}
            </div>
          </div>
        </div>
      )}
      {qr && isAdmin && <QrAdminActions identifier={identifier} onDone={setNotice} />}
    </div>
  );
}
