import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { useAuthStore } from "../stores/authStore";
import { offlineSessionStatus } from "../../shared/session/offlineGuard";

const hours = (ms: number) => Math.max(1, Math.ceil(ms / 3600_000));

/** Aviso nas últimas 12 horas das 48 de trabalho sem ligação ao servidor. */
export default function OfflineSessionBanner() {
  const token = useAuthStore(s => s.token);
  const [remaining, setRemaining] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => { const s = offlineSessionStatus(token); setRemaining(s.warn ? s.remaining : null); };
    tick();
    const timer = setInterval(tick, 60_000);
    return () => clearInterval(timer);
  }, [token]);
  if (remaining === null) return null;
  const h = hours(remaining);
  return (
    <div role="status" data-testid="offline-session-banner" className="flex items-start gap-2 border-b border-docid-tertiary/40 bg-docid-tertiary/10 px-4 py-2.5 text-sm text-docid-text sm:px-6">
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-docid-tertiary" />
      <span>Sem ligação ao servidor há muito tempo. Por segurança, a sessão termina {h === 1 ? "dentro de 1 hora" : `dentro de ${h} horas`} se não se ligar à Internet; o que fez fica guardado neste computador.</span>
    </div>
  );
}
