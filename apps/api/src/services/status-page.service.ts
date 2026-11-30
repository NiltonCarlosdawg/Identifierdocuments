/**
 * Página pública do estado do serviço (docid.milvendas.ao/estado): o estado agora, 90 dias de
 * disponibilidade por dia e as quebras recentes. Vem da monitorização própria
 * (scripts/monitor.sh → service_probes / service_events, uma sondagem por minuto).
 *
 * As sondagens só ficam 30 dias; `rollupDays` resume-as por dia de Luanda em `service_daily`
 * (migração 0044) antes de serem apagadas. Minutos em manutenção anunciada não contam como
 * indisponibilidade. Nada de motivos nem detalhes internos: só estados, datas e durações.
 */
import { and, desc, gte, inArray, sql } from "drizzle-orm";
import type { DB } from "../db";
import { serviceDaily, serviceEvents, serviceProbes } from "../db/schema";
import { getMaintenanceUntil, monitorDir, pairIncidents, platformTx } from "./monitoring.service";

export const STATUS_DAYS = 90;
const MINUTE = 60_000;
const TZ = "Africa/Luanda";

export const dayOf = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface DayRollup { day: string; probes: number; ok: number; downMinutes: number; incidents: number; maintenanceMinutes: number; p50Ms: number | null }

/**
 * Regra pura: sondagens e quebras → um resumo por dia. Uma sondagem falhada dentro de uma quebra
 * em manutenção conta como manutenção; as outras como indisponibilidade (1 sondagem = 1 minuto).
 */
export function rollup(probes: Array<{ ts: Date; ok: boolean; ms: number }>,
  incidents: Array<{ start: string; end: string | null; maintenance: boolean }>, now = new Date()): DayRollup[] {
  const maint = incidents.filter((i) => i.maintenance).map((i) => [Date.parse(i.start), i.end ? Date.parse(i.end) : now.getTime()] as const);
  const days = new Map<string, DayRollup & { ms: number[] }>();
  const get = (day: string) => {
    let d = days.get(day);
    if (!d) { d = { day, probes: 0, ok: 0, downMinutes: 0, incidents: 0, maintenanceMinutes: 0, p50Ms: null, ms: [] }; days.set(day, d); }
    return d;
  };
  for (const p of probes) {
    const d = get(dayOf(p.ts));
    d.probes++;
    if (p.ok) { d.ok++; d.ms.push(p.ms); continue; }
    const t = p.ts.getTime();
    if (maint.some(([a, b]) => t >= a && t <= b)) d.maintenanceMinutes++;
    else d.downMinutes++;
  }
  for (const i of incidents) if (!i.maintenance) get(dayOf(new Date(i.start))).incidents++;
  return [...days.values()].map(({ ms, ...d }) => {
    ms.sort((a, b) => a - b);
    return { ...d, p50Ms: ms.length ? ms[Math.floor(ms.length / 2)] : null };
  }).sort((a, b) => a.day.localeCompare(b.day));
}

/** Recalcula os dias que ainda têm sondagens (os últimos 30) e guarda-os. */
export async function rollupDays(now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - 31 * 24 * 60 * MINUTE);
  return platformTx(async (tx) => {
    const probes = await tx.select().from(serviceProbes).where(gte(serviceProbes.ts, since));
    if (!probes.length) return 0;
    const events = await tx.select().from(serviceEvents)
      .where(and(gte(serviceEvents.ts, new Date(since.getTime() - 24 * 60 * MINUTE)), inArray(serviceEvents.kind, ["down", "up"])));
    // O primeiro dia pode estar incompleto (a janela corta-o a meio): fica o resumo que já existia.
    const firstFull = dayOf(new Date(since.getTime() + 24 * 60 * MINUTE));
    const rows = rollup(probes, pairIncidents(events), now).filter((d) => d.day >= firstFull);
    for (const d of rows) {
      await tx.insert(serviceDaily).values({ ...d, updatedAt: now }).onConflictDoUpdate({
        target: serviceDaily.day,
        set: { probes: d.probes, ok: d.ok, downMinutes: d.downMinutes, incidents: d.incidents, maintenanceMinutes: d.maintenanceMinutes, p50Ms: d.p50Ms, updatedAt: now },
      });
    }
    // Os resumos mais antigos que 400 dias já não aparecem em lado nenhum.
    await tx.delete(serviceDaily).where(sql`${serviceDaily.day} < ${shift(dayOf(now), -400)}`);
    return rows.length;
  });
}

export type CurrentState = "operational" | "down" | "maintenance" | "unknown";

export interface PublicStatus {
  state: CurrentState;
  checkedAt: string | null;
  /** Disponibilidade nos dias com dados, em %, com 3 casas. */
  uptime90: number | null;
  days: Array<{ day: string; uptime: number | null; downMinutes: number; incidents: number; maintenanceMinutes: number }>;
  /** Quebras dos últimos 30 dias (as sondagens antigas já foram resumidas). */
  incidents: Array<{ start: string; end: string | null; durationMinutes: number | null; maintenance: boolean }>;
  generatedAt: string;
}

export function uptimeOf(probes: number, downMinutes: number): number | null {
  return probes ? Math.round(((probes - Math.min(downMinutes, probes)) / probes) * 100_000) / 1000 : null;
}

export async function buildPublicStatus(tx: DB, now = new Date(), maintenanceUntil: number | null = null): Promise<PublicStatus> {
  const today = dayOf(now);
  const first = shift(today, -(STATUS_DAYS - 1));
  const saved = await tx.select().from(serviceDaily).where(gte(serviceDaily.day, first));
  const byDay = new Map(saved.map((d) => [d.day, d]));
  // Hoje (e o que ainda não foi resumido) a partir das sondagens: a página nunca fica atrasada.
  const fresh = await tx.select().from(serviceProbes).where(gte(serviceProbes.ts, new Date(Date.parse(`${shift(today, -1)}T00:00:00+01:00`))));
  const freshEvents = await tx.select().from(serviceEvents).where(and(gte(serviceEvents.ts, new Date(now.getTime() - 3 * 24 * 60 * MINUTE)), inArray(serviceEvents.kind, ["down", "up"])));
  for (const d of rollup(fresh, pairIncidents(freshEvents), now)) if (d.day >= shift(today, -1)) byDay.set(d.day, { ...d, updatedAt: now } as any);

  const days: PublicStatus["days"] = [];
  let probes = 0, down = 0;
  for (let i = STATUS_DAYS - 1; i >= 0; i--) {
    const day = shift(today, -i);
    const d = byDay.get(day);
    if (d) { probes += d.probes; down += d.downMinutes; }
    days.push({ day, uptime: d ? uptimeOf(d.probes, d.downMinutes) : null, downMinutes: d?.downMinutes ?? 0, incidents: d?.incidents ?? 0, maintenanceMinutes: d?.maintenanceMinutes ?? 0 });
  }

  const [last] = await tx.select().from(serviceProbes).orderBy(desc(serviceProbes.ts)).limit(1);
  const recent = last && now.getTime() - last.ts.getTime() < 5 * MINUTE;
  const state: CurrentState = maintenanceUntil && maintenanceUntil > now.getTime() ? "maintenance" : !recent ? "unknown" : last.ok ? "operational" : "down";

  const events = await tx.select().from(serviceEvents).where(and(gte(serviceEvents.ts, new Date(now.getTime() - 30 * 24 * 60 * MINUTE)), inArray(serviceEvents.kind, ["down", "up"])));
  const incidents = pairIncidents(events).reverse().slice(0, 20).map((i) => ({
    start: i.start, end: i.end, maintenance: i.maintenance,
    durationMinutes: i.durationS != null ? Math.max(1, Math.round(i.durationS / 60)) : null,
  }));
  return { state, checkedAt: last?.ts.toISOString() ?? null, uptime90: uptimeOf(probes, down), days, incidents, generatedAt: now.toISOString() };
}

let cache: { at: number; data: PublicStatus } | null = null;
/** Para o site: guardado 60 s (é uma página pública e o cálculo lê milhares de sondagens). */
export async function getPublicStatus(now = new Date()): Promise<PublicStatus> {
  if (cache && now.getTime() - cache.at < 60_000) return cache.data;
  const maintenanceUntil = await getMaintenanceUntil(monitorDir(), now).then((d: any) => (d ? new Date(d).getTime() : null)).catch(() => null);
  const data = await platformTx((tx) => buildPublicStatus(tx, now, maintenanceUntil));
  cache = { at: now.getTime(), data };
  return data;
}
export const resetStatusCache = () => { cache = null; };
