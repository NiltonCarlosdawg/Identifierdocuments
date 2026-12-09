import { useCallback, useEffect, useState } from "react";
import { api } from "../../../infrastructure/di/container";
import { StatusChip, askConfirm } from "../docid-ui";
import { mapError } from "../../../shared/errors/mapError";
import { useAuthStore } from "../../stores/authStore";
import { PenLine, FileCheck2, Download, X, Ban } from "lucide-react";

/**
 * Assinatura electrónica do documento (0053): pedir assinaturas a colegas, assinar na ordem,
 * recusar com motivo, cancelar e descarregar o certificado de conclusão.
 */
interface Signer {
  id: string; userId: string; name: string; email: string; orderIndex: number;
  status: "pending" | "signed" | "declined"; signedAt: string | null; declinedAt: string | null;
  declineReason: string | null; signatureKind: "typed" | "drawn" | null; recordHash: string | null;
}

export interface SignatureRequest {
  id: string; title: string; message: string | null; status: "pending" | "completed" | "declined" | "cancelled" | "expired";
  expiresAt: string; completedAt: string | null; documentSha256: string | null; completionHash: string | null;
  createdAt: string; createdBy: string;
  creator: { id: string; fullName: string } | null;
  signers: Signer[];
  mine: Signer | null;
  canCancel: boolean;
}

interface UserOption { id: string; fullName: string; email: string }

const STATUS: Record<string, { label: string; tone: "neutral" | "success" | "warning" | "error" }> = {
  pending: { label: "A decorrer", tone: "warning" },
  completed: { label: "Assinado", tone: "success" },
  declined: { label: "Recusado", tone: "error" },
  cancelled: { label: "Cancelado", tone: "neutral" },
  expired: { label: "Prazo passado", tone: "error" },
};

function daysLeft(iso: string): number {
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
}

export default function DocumentSignatures({ documentId, onChanged }: { documentId: string; onChanged?: () => void }) {
  const me = useAuthStore(s => s.user);
  const [requests, setRequests] = useState<SignatureRequest[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [signTarget, setSignTarget] = useState<SignatureRequest | null>(null);

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await api.get<{ data: SignatureRequest[] }>(`/documents/${documentId}/signatures`);
      setRequests(res.data || []);
    } catch (err) {
      setError(mapError(err, "Não foi possível carregar as assinaturas."));
      setRequests([]);
    }
  }, [documentId]);

  useEffect(() => { void load(); }, [load]);

  const decline = async (request: SignatureRequest) => {
    const reason = window.prompt("Motivo da recusa (fica registado):", "");
    if (reason === null) return;
    setError(""); setNotice("");
    try {
      await api.post(`/signatures/${request.id}/decline`, { reason: reason.trim() || undefined });
      setNotice("Assinatura recusada. Quem pediu foi avisado.");
      await load(); onChanged?.();
    } catch (err) {
      setError(mapError(err, "Não foi possível recusar a assinatura."));
    }
  };

  const cancel = async (request: SignatureRequest) => {
    if (!(await askConfirm({ title: "Cancelar o pedido de assinatura?", message: "Quem ainda não assinou deixa de poder assinar.", confirmLabel: "Cancelar pedido", danger: true }))) return;
    setError(""); setNotice("");
    try {
      await api.post(`/signatures/${request.id}/cancel`, {});
      setNotice("Pedido cancelado.");
      await load(); onChanged?.();
    } catch (err) {
      setError(mapError(err, "Não foi possível cancelar o pedido."));
    }
  };

  const downloadCertificate = async (request: SignatureRequest) => {
    setError("");
    try {
      const blob = await api.getBlob(`/signatures/${request.id}/certificate`);
      if (!blob) throw new Error("vazio");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `certificado-assinatura-${request.id.slice(0, 8)}.pdf`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setError(mapError(err, "Não foi possível descarregar o certificado."));
    }
  };

  return (
    <div className="space-y-3" data-testid="document-signatures">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-docid-muted">Assinatura simples/avançada. Fica registado quem assinou, quando, de que IP e o hash da versão assinada.</p>
        <button onClick={() => setShowNew(true)} className="docid-button-secondary text-xs"><PenLine className="h-3.5 w-3.5" /> Pedir assinatura</button>
      </div>

      {error && <p className="rounded-lg border border-docid-error/30 bg-docid-error/10 p-2 text-xs text-docid-error" role="alert">{error}</p>}
      {notice && <p className="text-xs text-docid-secondary" role="status">{notice}</p>}

      {!requests ? <p className="text-sm text-docid-muted">A carregar...</p>
        : requests.length === 0 ? <p className="text-sm text-docid-muted">Este documento ainda não teve pedidos de assinatura.</p>
        : (
          <ul className="space-y-2">
            {requests.map(r => {
              const meta = STATUS[r.status] ?? STATUS.pending;
              const canSign = r.status === "pending" && r.mine?.status === "pending";
              const blocked = canSign && r.signers.some(s => s.orderIndex < (r.mine?.orderIndex ?? 0) && s.status !== "signed");
              const declineReason = r.signers.find(s => s.declineReason)?.declineReason ?? null;
              return (
                <li key={r.id} className="rounded-lg border border-docid-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 truncate text-sm font-medium text-docid-text">{r.title}</p>
                    <StatusChip tone={meta.tone}>{meta.label}</StatusChip>
                  </div>
                  <p className="mt-1 text-[11px] text-docid-muted">
                    Pedido por {r.creator?.fullName || "—"} · {new Date(r.createdAt).toLocaleString("pt-AO")}
                    {r.status === "pending" && ` · ${Math.max(0, daysLeft(r.expiresAt))} dia(s) para assinar`}
                    {r.completedAt && ` · concluído em ${new Date(r.completedAt).toLocaleString("pt-AO")}`}
                  </p>
                  {r.message && <p className="mt-1 text-xs text-docid-text">{r.message}</p>}

                  <ol className="mt-2 space-y-1">
                    {r.signers.map(s => (
                      <li key={s.id} className="flex items-center gap-2 text-xs">
                        <span className="w-4 text-docid-muted">{s.orderIndex + 1}.</span>
                        <span className="min-w-0 flex-1 truncate text-docid-text">{s.name}{s.userId === me?.id ? " (você)" : ""}</span>
                        {s.status === "signed" && <span className="text-docid-secondary">assinou {s.signedAt ? new Date(s.signedAt).toLocaleString("pt-AO") : ""}</span>}
                        {s.status === "declined" && <span className="text-docid-error">recusou</span>}
                        {s.status === "pending" && <span className="text-docid-muted">à espera</span>}
                      </li>
                    ))}
                  </ol>
                  {declineReason && <p className="mt-1 text-[11px] text-docid-error">Motivo: {declineReason}</p>}

                  {(canSign || r.canCancel || r.status === "completed") && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {canSign && (
                        <button onClick={() => setSignTarget(r)} disabled={blocked} title={blocked ? "Falta a assinatura de quem vem antes" : undefined}
                          className="docid-button-primary text-xs"><PenLine className="h-3.5 w-3.5" /> Assinar</button>
                      )}
                      {canSign && <button onClick={() => void decline(r)} className="docid-button-secondary text-xs"><Ban className="h-3.5 w-3.5" /> Recusar</button>}
                      {r.canCancel && <button onClick={() => void cancel(r)} className="docid-button-secondary text-xs"><X className="h-3.5 w-3.5" /> Cancelar pedido</button>}
                      {r.status === "completed" && (
                        <button onClick={() => void downloadCertificate(r)} className="docid-button-secondary text-xs"><Download className="h-3.5 w-3.5" /> Certificado</button>
                      )}
                    </div>
                  )}
                  {r.completionHash && (
                    <p className="mt-2 break-all font-mono text-[10px] text-docid-muted">Hash de conclusão: {r.completionHash}</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}

      {showNew && (
        <NewSignatureModal documentId={documentId}
          onClose={() => setShowNew(false)}
          onCreated={async () => { setShowNew(false); setNotice("Pedido enviado aos assinantes."); await load(); onChanged?.(); }} />
      )}
      {signTarget && (
        <SignModal request={signTarget}
          onClose={() => setSignTarget(null)}
          onSigned={async (completed) => {
            setSignTarget(null);
            setNotice(completed ? "Assinou. O pedido está concluído e o certificado já pode ser descarregado." : "Assinou. Falta a assinatura das outras pessoas.");
            await load(); onChanged?.();
          }} />
      )}
    </div>
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-md rounded-xl border border-docid-border bg-docid-surface p-4 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-docid-text">{title}</h3>
          <button onClick={onClose} aria-label="Fechar" className="rounded p-1 text-docid-muted hover:bg-docid-surface-high hover:text-docid-text"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function NewSignatureModal({ documentId, onClose, onCreated }: { documentId: string; onClose: () => void; onCreated: () => Promise<void> }) {
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(14);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.get<{ data: UserOption[] }>("/users?limit=100")
      .then(r => setUsers((r.data || []).map(u => ({ id: u.id, fullName: u.fullName, email: u.email }))))
      .catch(err => setError(mapError(err, "Não foi possível listar as pessoas.")));
  }, []);

  const toggle = (id: string) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);

  const submit = async () => {
    setBusy(true); setError("");
    try {
      await api.post(`/documents/${documentId}/signatures`, {
        title: title.trim(), message: message.trim() || undefined, signerUserIds: picked, expiresInDays: days,
      });
      await onCreated();
    } catch (err) {
      setError(mapError(err, "Não foi possível criar o pedido."));
    } finally { setBusy(false); }
  };

  return (
    <Modal title="Pedir assinatura" onClose={onClose}>
      <div className="space-y-3">
        {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}
        <label className="block text-xs text-docid-muted">Nome do pedido
          <input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} className="docid-input mt-1 w-full text-sm" placeholder="Contrato de prestação de serviços" />
        </label>
        <label className="block text-xs text-docid-muted">Mensagem (opcional)
          <textarea value={message} onChange={e => setMessage(e.target.value)} maxLength={1000} rows={2} className="docid-input mt-1 w-full text-sm" />
        </label>
        <label className="block text-xs text-docid-muted">Prazo
          <select value={days} onChange={e => setDays(Number(e.target.value))} className="docid-input mt-1 w-full text-sm">
            {[3, 7, 14, 30, 60, 90].map(d => <option key={d} value={d}>{d} dias</option>)}
          </select>
        </label>
        <div>
          <p className="mb-1 text-xs text-docid-muted">Assinantes, por ordem (1 assina primeiro)</p>
          <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-docid-border p-2">
            {users.length === 0 && <p className="text-xs text-docid-muted">Sem pessoas disponíveis.</p>}
            {users.map(u => (
              <label key={u.id} className="flex items-center gap-2 text-sm text-docid-text">
                <input type="checkbox" checked={picked.includes(u.id)} onChange={() => toggle(u.id)} />
                <span className="min-w-0 truncate">{u.fullName} <span className="text-[11px] text-docid-muted">{u.email}</span></span>
                {picked.includes(u.id) && <span className="ml-auto text-[11px] text-docid-secondary">#{picked.indexOf(u.id) + 1}</span>}
              </label>
            ))}
          </div>
        </div>
        <p className="text-[11px] text-docid-muted">Fica registado o SHA-256 da versão atual do documento. Se o ficheiro mudar depois, a assinatura não corresponde.</p>
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="docid-button-secondary text-xs">Cancelar</button>
          <button onClick={() => void submit()} disabled={busy || !title.trim() || picked.length === 0} className="docid-button-primary text-xs">
            {busy ? "A enviar..." : "Enviar pedido"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function SignModal({ request, onClose, onSigned }: { request: SignatureRequest; onClose: () => void; onSigned: (completed: boolean) => Promise<void> }) {
  const [name, setName] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const expected = request.mine?.name ?? "";

  const submit = async () => {
    setBusy(true); setError("");
    try {
      const res = await api.post<{ data: { completed: boolean } }>(`/signatures/${request.id}/sign`, {
        kind: "typed", signatureData: name, consent,
      });
      await onSigned(res.data.completed);
    } catch (err) {
      setError(mapError(err, "Não foi possível assinar."));
    } finally { setBusy(false); }
  };

  return (
    <Modal title="Assinar documento" onClose={onClose}>
      <div className="space-y-3">
        {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}
        <div className="rounded-lg bg-docid-surface-high p-3">
          <p className="flex items-center gap-2 text-sm font-medium text-docid-text"><FileCheck2 className="h-4 w-4" /> {request.title}</p>
          {request.message && <p className="mt-1 text-xs text-docid-muted">{request.message}</p>}
          <p className="mt-2 text-[11px] text-docid-muted">Declaro que li o documento e que esta assinatura tem o valor de assinatura simples/avançada, nos termos do Decreto Legislativo Presidencial 14/26 e da Lei 23/11.</p>
        </div>
        <label className="block text-xs text-docid-muted">Escreva o seu nome completo
          <input value={name} onChange={e => setName(e.target.value)} className="docid-input mt-1 w-full text-sm" placeholder={expected} autoFocus />
          <span className="mt-1 block text-[11px] text-docid-muted">Tem de ser igual ao do perfil: {expected}</span>
        </label>
        <label className="flex items-start gap-2 text-xs text-docid-text">
          <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-0.5" />
          Confirmo que li o documento e aceito assinar com esta conta.
        </label>
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="docid-button-secondary text-xs">Fechar</button>
          <button onClick={() => void submit()} disabled={busy || !name.trim() || !consent} className="docid-button-primary text-xs">
            <PenLine className="h-3.5 w-3.5" /> {busy ? "A assinar..." : "Assinar"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
