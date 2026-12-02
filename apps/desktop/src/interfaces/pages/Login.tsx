import { useState } from "react";
import { KEY_LOGOUT_REASON } from "../../shared/session/offlineGuard";
import { browserLabel, webClientId } from "../../shared/webDevice";
import { IS_WEB } from "../../shared/platform";
import docidMark from "../../assets/docid-mark.png";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuthStore } from "../stores/authStore";
import { api, sync } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, Lock, LogIn, Mail } from "lucide-react";

type View = "login" | "forgot" | "reset" | "mfa";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  // A sessão terminou sozinha (48 horas sem ligação ao servidor): diz porquê, uma vez.
  const [notice] = useState(() => {
    try {
      const reason = sessionStorage.getItem(KEY_LOGOUT_REASON);
      sessionStorage.removeItem(KEY_LOGOUT_REASON);
      return reason === "offline" ? "Por segurança, a sessão terminou depois de 48 horas sem ligação ao servidor. Entre de novo para continuar; o que ficou por sincronizar mantém-se neste computador." : "";
    } catch { return ""; }
  });
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [view, setView] = useState<View>("login");
  // Verificação em dois passos: depois da palavra-passe, o código da app de autenticação.
  const [mfaToken, setMfaToken] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [token, setToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const login = useAuthStore(s => s.login);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const created = searchParams.get("created");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(""); setLoading(true);
    try {
      // Versão web: o navegador conta como dispositivo (e a sessão fica ligada a ele).
      const res: any = await api.post("/auth/login", { email, password, ...(IS_WEB ? { device: { clientId: webClientId(), name: browserLabel() } } : {}) });
      if (res.data.mfaRequired) { setMfaToken(res.data.mfaToken); setMfaCode(""); setView("mfa"); return; }
      await finishLogin(res.data);
    } catch (err: any) { setError(mapError(err, "Credenciais inválidas")); } finally { setLoading(false); }
  };

  const finishLogin = async (data: { token: string; user: any }) => {
    login(data.token, data.user);
    await sync.setCredentials(data.token);
    navigate("/");
  };

  const handleMfa = async (e: React.FormEvent) => {
    e.preventDefault(); setError(""); setLoading(true);
    try {
      const res: any = await api.post("/auth/login/mfa", { mfaToken, code: mfaCode.trim() });
      await finishLogin(res.data);
    } catch (err: any) {
      setError(mapError(err, "Código errado ou já usado."));
    } finally { setLoading(false); }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault(); setError(""); setInfo(""); setLoading(true);
    try {
      await api.post("/auth/forgot-password", { email });
      setInfo("Se o email existir, irá receber um código de redefinição. Introduza-o abaixo.");
      setView("reset");
    } catch (err: any) { setError(mapError(err, "Não foi possível processar o pedido")); } finally { setLoading(false); }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault(); setError(""); setInfo(""); setLoading(true);
    try {
      await api.post("/auth/reset-password", { token: token.trim(), newPassword });
      setToken(""); setNewPassword(""); setPassword("");
      setInfo("Palavra-passe reposta. Entre com a nova palavra-passe.");
      setView("login");
    } catch (err: any) { setError(mapError(err, "Código inválido ou expirado")); } finally { setLoading(false); }
  };

  const goTo = (v: View) => { setError(""); setInfo(""); setView(v); };

  const emailField = (
    <div><label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-docid-muted">E-mail</label><div className="relative"><Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-docid-outline" /><input data-testid="login-email" type="email" value={email} onChange={e => setEmail(e.target.value)} className="docid-input w-full pl-10" placeholder="nome@empresa.com" required /></div></div>
  );

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-docid-background p-6 text-docid-text">
      <div className="pointer-events-none absolute left-[-20%] top-1/4 h-96 w-96 rounded-full bg-docid-primary/10 blur-3xl" />
      <div className="pointer-events-none absolute bottom-1/4 right-[-20%] h-96 w-96 rounded-full bg-docid-secondary/10 blur-3xl" />
      <div className="docid-panel relative z-10 w-full max-w-[400px] p-8 shadow-2xl shadow-black/20">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-3 flex items-center gap-2"><img src={docidMark} alt="" width={32} height={32} className="h-8 w-8 select-none" draggable={false} /><h1 className="text-xl font-bold text-docid-primary-soft">DocID</h1></div>
          <p className="text-sm text-docid-muted">{view === "login" ? "Gestão Documental Empresarial" : view === "forgot" ? "Recuperar acesso" : view === "mfa" ? "Verificação em dois passos" : "Redefinir palavra-passe"}</p>
        </div>

        {view === "login" && (
          <form onSubmit={handleSubmit} className="space-y-4">
            {emailField}
            <div><label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-docid-muted">Palavra-passe</label><div className="relative"><Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-docid-outline" /><input data-testid="login-password" type={showPassword ? "text" : "password"} value={password} onChange={e => setPassword(e.target.value)} className="docid-input w-full pl-10 pr-10" placeholder="••••••••" required /><button type="button" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? "Ocultar palavra-passe" : "Mostrar palavra-passe"} className="absolute right-3 top-1/2 -translate-y-1/2 text-docid-outline transition hover:text-docid-text">{showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button></div></div>
            <div className="flex justify-end text-sm"><button type="button" onClick={() => goTo("forgot")} className="text-docid-link hover:underline">Esqueceu a palavra-passe?</button></div>
            {created && <p className="rounded-lg border border-docid-secondary/30 bg-docid-secondary/10 p-3 text-sm text-docid-secondary">Organização criada com sucesso! Faça login para continuar.</p>}
            {notice && <p className="rounded-lg border border-docid-tertiary/40 bg-docid-tertiary/10 p-3 text-sm text-docid-text" role="status" data-testid="login-offline-notice">{notice}</p>}
            {info && <p className="flex items-start gap-2 rounded-lg border border-docid-secondary/30 bg-docid-secondary/10 p-3 text-sm text-docid-secondary"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{info}</p>}
            {error && <p className="rounded-lg border border-docid-error/30 bg-docid-error/10 p-3 text-sm text-docid-error">{error}</p>}
            <button data-testid="login-submit" type="submit" disabled={loading} className="docid-button-primary w-full py-3">{loading ? "A entrar..." : "Entrar"} <LogIn className="h-4 w-4" /></button>
          </form>
        )}

        {view === "forgot" && (
          <form onSubmit={handleForgot} className="space-y-4">
            <p className="text-sm text-docid-muted">Indique o seu e-mail e enviamos um código para redefinir a palavra-passe (válido durante 15 minutos).</p>
            {emailField}
            {error && <p className="rounded-lg border border-docid-error/30 bg-docid-error/10 p-3 text-sm text-docid-error">{error}</p>}
            <button type="submit" disabled={loading} className="docid-button-primary w-full py-3">{loading ? "A enviar..." : "Enviar código"}</button>
            <button type="button" onClick={() => goTo("login")} className="flex w-full items-center justify-center gap-2 text-sm text-docid-muted hover:text-docid-text"><ArrowLeft className="h-4 w-4" /> Voltar ao login</button>
          </form>
        )}

        {view === "mfa" && (
          <form onSubmit={handleMfa} className="space-y-4" data-testid="login-mfa">
            <p className="text-sm text-docid-text">Abra a aplicação de autenticação no telemóvel e escreva o código de 6 dígitos do DocID.</p>
            <div>
              <label htmlFor="mfa-code" className="mb-2 block text-xs font-semibold uppercase tracking-wider text-docid-muted">Código</label>
              <input id="mfa-code" data-testid="login-mfa-code" value={mfaCode} onChange={e => setMfaCode(e.target.value)} autoFocus autoComplete="one-time-code" inputMode="text" maxLength={20}
                className="docid-input w-full text-center font-mono text-lg tracking-widest" placeholder="000000" required />
              <p className="mt-1.5 text-xs text-docid-muted">Sem o telemóvel? Use um dos códigos de recuperação (formato xxxx-xxxx).</p>
            </div>
            {error && <p className="rounded-lg border border-docid-error/30 bg-docid-error/10 p-3 text-sm text-docid-error">{error}</p>}
            <button data-testid="login-mfa-submit" type="submit" disabled={loading || mfaCode.trim().length < 6} className="docid-button-primary w-full py-3">{loading ? "A verificar..." : "Confirmar"}</button>
            <button type="button" onClick={() => goTo("login")} className="flex w-full items-center justify-center gap-2 text-sm text-docid-muted hover:text-docid-text"><ArrowLeft className="h-4 w-4" /> Voltar</button>
          </form>
        )}

        {view === "reset" && (
          <form onSubmit={handleReset} className="space-y-4">
            <div><label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-docid-muted">Código de redefinição</label><div className="relative"><KeyRound className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-docid-outline" /><input type="text" value={token} onChange={e => setToken(e.target.value)} className="docid-input w-full pl-10" placeholder="Código recebido por e-mail" required /></div></div>
            <div><label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-docid-muted">Nova palavra-passe</label><div className="relative"><Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-docid-outline" /><input type={showPassword ? "text" : "password"} value={newPassword} onChange={e => setNewPassword(e.target.value)} className="docid-input w-full pl-10 pr-10" placeholder="••••••••" minLength={6} required /><button type="button" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? "Ocultar palavra-passe" : "Mostrar palavra-passe"} className="absolute right-3 top-1/2 -translate-y-1/2 text-docid-outline transition hover:text-docid-text">{showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button></div></div>
            {error && <p className="rounded-lg border border-docid-error/30 bg-docid-error/10 p-3 text-sm text-docid-error">{error}</p>}
            <button type="submit" disabled={loading} className="docid-button-primary w-full py-3">{loading ? "A repor..." : "Repor palavra-passe"}</button>
            <button type="button" onClick={() => goTo("login")} className="flex w-full items-center justify-center gap-2 text-sm text-docid-muted hover:text-docid-text"><ArrowLeft className="h-4 w-4" /> Voltar ao login</button>
          </form>
        )}

        <div className="mt-8 border-t border-docid-border pt-6 text-center">
          <p className="mb-3 text-sm text-docid-muted">A sua organização ainda não usa o DocID?</p>
          <button type="button" className="docid-button-secondary" onClick={() => navigate("/onboarding")}>Criar organização</button>
        </div>
        <p className="mt-8 text-center text-xs uppercase tracking-wider text-docid-outline">© 2026 · Luanda, Angola</p>
      </div>
    </main>
  );
}
