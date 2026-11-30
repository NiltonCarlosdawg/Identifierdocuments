import { useEffect, useState } from "react";

/** Página pública do estado do serviço (GET /public/status, actualizada de minuto a minuto). */
const API = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "https://didall.milvendas.ao";

interface Day { day: string; uptime: number | null; downMinutes: number; incidents: number; maintenanceMinutes: number }
interface Status {
  state: "operational" | "down" | "maintenance" | "unknown";
  checkedAt: string | null;
  uptime90: number | null;
  days: Day[];
  incidents: Array<{ start: string; end: string | null; durationMinutes: number | null; maintenance: boolean }>;
}

const STATE = {
  operational: { title: "Todos os sistemas a funcionar", tone: "border-docid-secondary bg-docid-secondary/10" },
  down: { title: "O serviço está com problemas", tone: "border-docid-error bg-docid-error/10" },
  maintenance: { title: "Manutenção em curso", tone: "border-docid-tertiary bg-docid-tertiary/10" },
  unknown: { title: "Sem dados recentes", tone: "border-docid-border bg-docid-surface" },
} as const;

const fmtDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("pt-AO", { day: "numeric", month: "short", year: "numeric" });
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString("pt-AO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const duration = (m: number | null) => m == null ? "em curso" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;

/** Cor de cada dia: verde ≥ 99,9 %, âmbar ≥ 99 %, vermelho abaixo; cinzento sem dados. */
export function barColor(d: Day): string {
  if (d.uptime == null) return "bg-docid-border";
  if (d.uptime >= 99.9) return "bg-docid-secondary";
  if (d.uptime >= 99) return "bg-docid-tertiary";
  return "bg-docid-error";
}

function dayTitle(d: Day): string {
  if (d.uptime == null) return `${fmtDay(d.day)}: sem dados`;
  const parts = [`${fmtDay(d.day)}: ${d.uptime.toLocaleString("pt-AO")} % disponível`];
  if (d.downMinutes) parts.push(`${d.downMinutes} min em baixo`);
  if (d.maintenanceMinutes) parts.push(`${d.maintenanceMinutes} min de manutenção`);
  return parts.join(" · ");
}

export default function StatusPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const load = () => fetch(`${API}/public/status`).then(async (r) => {
      if (!r.ok) throw new Error();
      setStatus((await r.json()).data); setError("");
    }).catch(() => setError("Não foi possível obter o estado. Se a página continuar sem dados, o serviço pode estar em baixo."));
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  const st = status ? STATE[status.state] : null;
  return (
    <main className="min-h-screen bg-docid-bg px-4 py-8 text-docid-text">
      <div className="mx-auto max-w-3xl">
        <a href="/" className="mb-6 inline-block text-lg font-bold tracking-tight text-docid-text">DocID</a>
        <h1 className="mb-1 text-2xl font-bold">Estado do serviço</h1>
        <p className="mb-6 text-sm text-docid-muted">A API do DocID é verificada a cada minuto. Esta página actualiza-se sozinha.</p>

        {error && <p className="mb-4 rounded-xl border border-docid-error bg-docid-error/10 p-4 text-sm text-docid-error" role="alert">{error}</p>}
        {!status && !error && <p className="rounded-xl border border-docid-border bg-docid-surface p-5 text-sm" role="status">A carregar…</p>}

        {status && st && (
          <>
            <div className={`mb-6 rounded-xl border-2 p-5 ${st.tone}`} data-testid="status-state" data-state={status.state}>
              <p className="text-xl font-bold">{st.title}</p>
              {status.checkedAt && <p className="mt-1 text-sm text-docid-muted">Última verificação: {fmtDateTime(status.checkedAt)}</p>}
            </div>

            <section className="mb-6 rounded-xl border border-docid-border bg-docid-surface p-5">
              <div className="mb-3 flex items-baseline justify-between gap-4">
                <h2 className="font-semibold">API e aplicação</h2>
                <p className="text-sm text-docid-muted" data-testid="status-uptime">
                  {status.uptime90 == null ? "Sem dados" : `${status.uptime90.toLocaleString("pt-AO")} % nos últimos 90 dias`}
                </p>
              </div>
              <div className="flex h-10 items-stretch gap-[2px]" role="img" aria-label="Disponibilidade por dia, nos últimos 90 dias" data-testid="status-bars">
                {status.days.map((d) => <span key={d.day} title={dayTitle(d)} className={`flex-1 rounded-sm ${barColor(d)}`} />)}
              </div>
              <div className="mt-2 flex justify-between text-xs text-docid-muted"><span>há 90 dias</span><span>hoje</span></div>
            </section>

            <section className="rounded-xl border border-docid-border bg-docid-surface p-5">
              <h2 className="mb-3 font-semibold">Quebras nos últimos 30 dias</h2>
              {status.incidents.length === 0 ? <p className="text-sm text-docid-muted">Nenhuma.</p> : (
                <ul className="divide-y divide-docid-border" data-testid="status-incidents">
                  {status.incidents.map((i) => (
                    <li key={i.start} className="flex justify-between gap-4 py-2 text-sm">
                      <span>{fmtDateTime(i.start)}{i.maintenance && <span className="ml-2 text-xs text-docid-muted">manutenção anunciada</span>}</span>
                      <span className="font-semibold">{duration(i.durationMinutes)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
        <p className="mt-8 text-xs text-docid-muted">Os dias contam no fuso de Luanda. As manutenções anunciadas não contam como indisponibilidade.</p>
      </div>
    </main>
  );
}
