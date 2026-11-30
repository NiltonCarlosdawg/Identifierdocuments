import { useEffect, useState } from "react";
import { MessageCircle } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";

interface Status { enabled: boolean; phone: string | null; verified: boolean; pending: boolean; optedOut: boolean }

const EVENTS: Array<[string, string]> = [
  ["whatsapp_document_expiring", "Documento a expirar"],
  ["whatsapp_approval_requested", "Aprovação pendente"],
  ["whatsapp_license_alert", "Licença a terminar (administradores)"],
];

/**
 * Perfil → WhatsApp: número com consentimento, confirmado por um código enviado por WhatsApp.
 * Só aparece quando a plataforma tem o WhatsApp ligado (GET /me/whatsapp → enabled).
 */
export default function WhatsAppSettings() {
  const [s, setS] = useState<Status | null>(null);
  const [phone, setPhone] = useState("");
  const [consent, setConsent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prefs, setPrefs] = useState<Record<string, boolean>>({});

  useEffect(() => {
    api.get<{ data: Status }>("/me/whatsapp").then(r => setS(r.data)).catch(() => setS(null));
    api.get<{ notificationPreferences?: Record<string, boolean> }>("/auth/me").then(r => setPrefs(r.notificationPreferences ?? {})).catch(() => {});
  }, []);
  if (!s?.enabled) return null;

  const run = async (fn: () => Promise<{ data: Status }>) => {
    setBusy(true); setError("");
    try { setS((await fn()).data); setCode(""); } catch (err) { setError(mapError(err, "Não foi possível concluir.")); } finally { setBusy(false); }
  };
  const togglePref = async (key: string, on: boolean) => {
    const next = { ...prefs, [key]: on };
    setPrefs(next);
    try { await api.patch("/auth/me/notifications-preferences", { [key]: on }); } catch { setPrefs(prefs); }
  };

  return (
    <div className="docid-panel space-y-4 p-6" data-testid="whatsapp-settings">
      <h2 className="flex items-center gap-2 text-base font-semibold"><MessageCircle className="h-4 w-4" /> WhatsApp</h2>
      {s.verified ? (
        <>
          <p className="text-sm text-docid-text">Recebe avisos no número <span className="font-mono">{s.phone}</span>.</p>
          <div className="space-y-2">
            {EVENTS.map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-sm text-docid-text">
                <input type="checkbox" checked={prefs[key] !== false && prefs.whatsapp !== false} onChange={e => togglePref(key, e.target.checked)} /> {label}
              </label>
            ))}
          </div>
          <button onClick={() => run(() => api.delete("/me/whatsapp"))} disabled={busy} className="docid-button-secondary text-docid-error">Deixar de receber por WhatsApp</button>
        </>
      ) : s.pending ? (
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); void run(() => api.post("/me/whatsapp/verify", { code })); }}>
          <p className="text-sm text-docid-text">Enviámos um código de 6 algarismos por WhatsApp para <span className="font-mono">{s.phone}</span>.</p>
          <div className="flex gap-2">
            <input value={code} onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" placeholder="000000" className="docid-input w-32 font-mono tracking-widest" aria-label="Código" />
            <button type="submit" disabled={busy || code.length !== 6} className="docid-button-primary">Confirmar</button>
            <button type="button" onClick={() => run(() => api.delete("/me/whatsapp"))} disabled={busy} className="docid-button-secondary">Cancelar</button>
          </div>
        </form>
      ) : (
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); void run(() => api.post("/me/whatsapp", { phone, consent })); }}>
          <p className="text-sm text-docid-muted">Receba no WhatsApp os avisos importantes: documentos a expirar, aprovações pendentes e a licença. Responda PARAR a qualquer mensagem para deixar de receber.</p>
          <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="923 456 789" className="docid-input w-full max-w-xs" aria-label="Número de telemóvel" />
          <label className="flex items-start gap-2 text-sm text-docid-text">
            <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-1" />
            <span>Aceito receber avisos do DocID por WhatsApp neste número.</span>
          </label>
          <button type="submit" disabled={busy || !phone.trim() || !consent} className="docid-button-primary">Enviar código</button>
        </form>
      )}
      {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}
    </div>
  );
}
