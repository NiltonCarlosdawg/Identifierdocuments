import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { Copy, Download, Globe, KeyRound, Mail, Monitor, ShieldCheck } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { IS_WEB } from "../../shared/platform";
import { webClientId } from "../../shared/webDevice";
import { askConfirm, StatusChip } from "./docid-ui";
import { downloadBlob } from "../../shared/helpers/download";

interface MfaStatus { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number; available: boolean; emailEnabled: boolean }

/**
 * Perfil → verificação em dois passos (TOTP): ligar com a app de autenticação do telemóvel (QR),
 * guardar os códigos de recuperação, desligar com a palavra-passe e um código.
 */
export function TwoFactorSettings() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => api.get<{ data: MfaStatus }>("/auth/mfa").then(r => setStatus(r.data)).catch(() => {}), []);
  useEffect(() => { void load(); }, [load]);

  const start = async () => {
    setBusy(true); setError("");
    try {
      const r = await api.post<{ data: { secret: string; otpauthUrl: string } }>("/auth/mfa/setup", {});
      setSetup({ secret: r.data.secret, qr: await QRCode.toDataURL(r.data.otpauthUrl, { margin: 1, width: 220 }) });
      setCode("");
    } catch (err) { setError(mapError(err, "Não foi possível começar a ativação.")); } finally { setBusy(false); }
  };
  const enable = async () => {
    setBusy(true); setError("");
    try {
      const r = await api.post<{ data: { recoveryCodes: string[] } }>("/auth/mfa/enable", { code: code.trim() });
      setRecovery(r.data.recoveryCodes); setSetup(null); setCode("");
      await load();
    } catch (err) { setError(mapError(err, "Código errado. Confirme a hora do telemóvel.")); } finally { setBusy(false); }
  };
  const disable = async () => {
    setBusy(true); setError("");
    try {
      await api.post("/auth/mfa/disable", { password, code: code.trim() });
      setDisabling(false); setPassword(""); setCode(""); setRecovery(null);
      await load();
    } catch (err) { setError(mapError(err, "Palavra-passe ou código errados.")); } finally { setBusy(false); }
  };

  if (!status) return null;
  return (
    <div className="docid-panel space-y-4 p-6" data-testid="mfa-settings">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold"><ShieldCheck className="h-4 w-4" /> Verificação em dois passos</h2>
        <StatusChip tone={status.enabled ? "success" : "neutral"}>{status.enabled ? "Ligada" : "Desligada"}</StatusChip>
      </div>
      <p className="text-sm text-docid-muted">Além da palavra-passe, pede um código de 6 dígitos de uma aplicação no telemóvel (Google Authenticator, Microsoft Authenticator, Authy…). Quem descobrir a sua palavra-passe não entra sem o telemóvel.</p>
      {error && <p className="text-sm text-docid-error" role="alert">{error}</p>}

      {recovery && (
        <div className="space-y-2 rounded-lg border border-docid-tertiary/40 bg-docid-tertiary/10 p-4" data-testid="mfa-recovery">
          <p className="text-sm font-medium text-docid-text">Guarde estes códigos de recuperação num sítio seguro. Cada um serve uma vez, se ficar sem o telemóvel. Não voltam a ser mostrados.</p>
          <ul className="grid grid-cols-2 gap-1 font-mono text-sm sm:grid-cols-5">{recovery.map(c => <li key={c}>{c}</li>)}</ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => navigator.clipboard?.writeText(recovery.join("\n"))} className="docid-button-secondary px-3 py-1.5 text-xs"><Copy className="h-3.5 w-3.5" /> Copiar</button>
            <button type="button" onClick={() => downloadBlob(new Blob([`Códigos de recuperação DocID\n\n${recovery.join("\n")}\n`], { type: "text/plain" }), "docid-codigos-recuperacao.txt")} className="docid-button-secondary px-3 py-1.5 text-xs"><Download className="h-3.5 w-3.5" /> Descarregar</button>
            <button type="button" onClick={() => setRecovery(null)} className="docid-button-secondary px-3 py-1.5 text-xs">Já guardei</button>
          </div>
        </div>
      )}

      {!status.enabled && !setup && (
        status.available
          ? <button type="button" onClick={start} disabled={busy} className="docid-button-primary" data-testid="mfa-start"><KeyRound className="h-4 w-4" /> Ligar a verificação em dois passos</button>
          : <p className="text-sm text-docid-muted">Ainda não está disponível neste servidor.</p>
      )}

      {setup && (
        <div className="space-y-3" data-testid="mfa-setup">
          <ol className="list-decimal space-y-1 pl-5 text-sm text-docid-text">
            <li>Na aplicação de autenticação, acrescente uma conta e leia este QR.</li>
            <li>Escreva o código de 6 dígitos que aparece.</li>
          </ol>
          <div className="flex flex-wrap items-start gap-4">
            <img src={setup.qr} alt="QR para a aplicação de autenticação" width={180} height={180} className="rounded-lg bg-white p-2" />
            <div className="min-w-0 space-y-2 text-xs text-docid-muted">
              <p>Não consegue ler o QR? Escreva esta chave:</p>
              <p className="break-all font-mono text-sm text-docid-text" data-testid="mfa-secret">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <input value={code} onChange={e => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000" aria-label="Código da aplicação" data-testid="mfa-code"
              className="docid-input w-36 text-center font-mono tracking-widest" />
            <button type="button" onClick={enable} disabled={busy || code.trim().length !== 6} className="docid-button-primary" data-testid="mfa-enable">Confirmar e ligar</button>
            <button type="button" onClick={() => setSetup(null)} className="docid-button-secondary">Cancelar</button>
          </div>
        </div>
      )}

      {status.enabled && !disabling && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-docid-muted">
          <span>{status.recoveryCodesLeft} códigos de recuperação por usar.</span>
          <button type="button" onClick={() => { setDisabling(true); setError(""); }} className="docid-button-secondary text-docid-error">Desligar</button>
        </div>
      )}
      {status.enabled && disabling && (
        <div className="flex flex-wrap gap-2">
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Palavra-passe" aria-label="Palavra-passe" className="docid-input w-48" />
          <input value={code} onChange={e => setCode(e.target.value)} placeholder="Código" aria-label="Código da aplicação ou de recuperação" maxLength={20} className="docid-input w-36 font-mono" />
          <button type="button" onClick={disable} disabled={busy || !password || code.trim().length < 6} className="docid-button-primary bg-docid-error text-docid-on-error">Desligar</button>
          <button type="button" onClick={() => setDisabling(false)} className="docid-button-secondary">Voltar</button>
        </div>
      )}
    </div>
  );
}

/**
 * Perfil → verificação em dois passos por e-mail: o código é enviado para o e-mail da conta.
 * Pode ser usada em paralelo com a aplicação de autenticação.
 */
export function EmailMfaSettings() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [disabling, setDisabling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => api.get<{ data: MfaStatus }>("/auth/mfa").then(r => setStatus(r.data)).catch(() => {}), []);
  useEffect(() => { void load(); }, [load]);

  const request = async () => {
    setBusy(true); setError("");
    try { await api.post("/auth/mfa/email/enable", {}); setPending(true); setCode(""); }
    catch (err) { setError(mapError(err, "Não foi possível enviar o código.")); }
    finally { setBusy(false); }
  };
  const enable = async () => {
    setBusy(true); setError("");
    try { await api.post("/auth/mfa/email/verify", { code: code.trim() }); setPending(false); setCode(""); await load(); }
    catch (err) { setError(mapError(err, "Código errado ou expirado.")); }
    finally { setBusy(false); }
  };
  const disable = async () => {
    setBusy(true); setError("");
    try { await api.post("/auth/mfa/email/disable", { password }); setDisabling(false); setPassword(""); await load(); }
    catch (err) { setError(mapError(err, "Palavra-passe errada.")); }
    finally { setBusy(false); }
  };

  if (!status) return null;
  return (
    <div className="docid-panel space-y-4 p-6" data-testid="email-mfa-settings">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold"><ShieldCheck className="h-4 w-4" /> Verificação em dois passos por e-mail</h2>
        <StatusChip tone={status.emailEnabled ? "success" : "neutral"}>{status.emailEnabled ? "Ligada" : "Desligada"}</StatusChip>
      </div>
      <p className="text-sm text-docid-muted">Além da palavra-passe, pede um código de 6 dígitos enviado para o seu e-mail. Pode usar-se em conjunto com a aplicação de autenticação.</p>
      {error && <p className="text-sm text-docid-error" role="alert">{error}</p>}

      {!status.emailEnabled && !pending && (
        <button type="button" onClick={request} disabled={busy} className="docid-button-primary" data-testid="email-mfa-enable"><Mail className="h-4 w-4" /> Ligar a verificação por e-mail</button>
      )}

      {pending && (
        <div className="flex flex-wrap gap-2">
          <input value={code} onChange={e => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={10} placeholder="000000" aria-label="Código recebido por e-mail" data-testid="email-mfa-code"
            className="docid-input w-36 text-center font-mono tracking-widest" />
          <button type="button" onClick={enable} disabled={busy || code.trim().length < 6} className="docid-button-primary" data-testid="email-mfa-confirm">Confirmar e ligar</button>
          <button type="button" onClick={() => { setPending(false); setCode(""); }} className="docid-button-secondary">Cancelar</button>
        </div>
      )}

      {status.emailEnabled && !disabling && (
        <button type="button" onClick={() => { setDisabling(true); setError(""); }} className="docid-button-secondary text-docid-error">Desligar</button>
      )}
      {status.emailEnabled && disabling && (
        <div className="flex flex-wrap gap-2">
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Palavra-passe" aria-label="Palavra-passe" className="docid-input w-48" />
          <button type="button" onClick={disable} disabled={busy || !password} className="docid-button-primary bg-docid-error text-docid-on-error">Desligar</button>
          <button type="button" onClick={() => setDisabling(false)} className="docid-button-secondary">Voltar</button>
        </div>
      )}
    </div>
  );
}

interface MyDevice { id: string; name: string; kind: "desktop" | "web"; status: string; clientId: string | null; lastSeenAt: string | null }

/** Perfil → os meus dispositivos: computadores com a app e navegadores onde entrei. */
export function MyDevices() {
  const [devices, setDevices] = useState<MyDevice[] | null>(null);
  const [error, setError] = useState("");
  const currentClient = IS_WEB ? webClientId() : null;
  const load = useCallback(() => api.get<{ data: MyDevice[] }>("/devices/mine").then(r => setDevices(r.data)).catch(() => setDevices([])), []);
  useEffect(() => { void load(); }, [load]);

  const end = async (d: MyDevice) => {
    if (!(await askConfirm({ title: "Terminar a sessão neste navegador?", message: `Sai do DocID em «${d.name}». Para voltar a entrar nesse navegador é preciso a palavra-passe.`, confirmLabel: "Terminar sessão", danger: true }))) return;
    setError("");
    try { await api.post(`/devices/${d.id}/end-session`, {}); await load(); }
    catch (err) { setError(mapError(err, "Não foi possível terminar a sessão.")); }
  };

  if (!devices || devices.length === 0) return null;
  return (
    <div className="mt-5 space-y-2" data-testid="my-devices">
      <p className="text-sm font-medium text-docid-text">Os meus dispositivos</p>
      {error && <p className="text-xs text-docid-error">{error}</p>}
      <ul className="divide-y divide-docid-border rounded-lg border border-docid-border">
        {devices.map(d => (
          <li key={d.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-sm">
            {d.kind === "web" ? <Globe className="h-4 w-4 shrink-0 text-docid-muted" /> : <Monitor className="h-4 w-4 shrink-0 text-docid-muted" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-docid-text">{d.name}{d.kind === "web" && d.clientId === currentClient && <span className="ml-2"><StatusChip tone="info">Este navegador</StatusChip></span>}</span>
              <span className="block text-xs text-docid-muted">{d.kind === "web" ? "Navegador" : "Aplicação"} · {d.status === "active" ? (d.lastSeenAt ? `visto a ${new Date(d.lastSeenAt).toLocaleDateString("pt-AO")}` : "ativo") : "sessão terminada"}</span>
            </span>
            {d.kind === "web" && d.status === "active" && d.clientId !== currentClient && (
              <button type="button" onClick={() => void end(d)} className="docid-button-secondary px-2.5 py-1.5 text-xs text-docid-error" aria-label={`Terminar sessão em ${d.name}`}>Terminar sessão</button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
