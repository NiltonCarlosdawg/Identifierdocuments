import { mkdir, open, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { and, desc, gte, inArray, lt, sql } from "drizzle-orm";
import { db, type DB } from "../db";
import { serviceEvents, serviceMetrics, serviceProbes } from "../db/schema";
import { logger } from "../lib/logger";
import { takeCounters } from "../lib/metrics";
import { queueWaitingCount } from "../jobs/queues";

/**
 * Monitorização própria (BACKLOG, Fase 15).
 *  - O watchdog (run.sh + scripts/monitor.sh) mede o /health a cada minuto, detecta quedas e
 *    envia os alertas; escreve tudo em MONITOR_DIR/events.jsonl.
 *  - A API importa esse ficheiro, guarda as suas métricas por minuto e apaga o que tiver mais de
 *    30 dias. GET /platform/status junta tudo para o painel.
 * Tabelas sem tenant, só com app.platform_admin (migração 0034).
 */
const RETENTION_DAYS = 30;
const MINUTE = 60_000;

export const monitorDir = () => process.env.MONITOR_DIR || join(process.cwd(), "monitor");

export function platformTx<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.platform_admin', 'on', true)`);
    return fn(tx as unknown as DB);
  });
}

type Line =
  | { kind: "probe"; ts: string; ok: boolean; ms: number }
  | { kind: "down" | "up" | "restart" | "start" | "alert"; ts: string; reason?: string; durationS?: number | null; maintenance?: boolean };

const EVENT_KINDS = new Set(["down", "up", "restart", "start", "alert"]);

export function parseMonitorLines(text: string): { probes: Array<typeof serviceProbes.$inferInsert>; events: Array<typeof serviceEvents.$inferInsert> } {
  const probes: Array<typeof serviceProbes.$inferInsert> = [];
  const events: Array<typeof serviceEvents.$inferInsert> = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let l: Line;
    try { l = JSON.parse(raw); } catch { continue; } // linha cortada a meio: ignora
    const ts = new Date(l.ts);
    if (Number.isNaN(ts.getTime())) continue;
    if (l.kind === "probe") probes.push({ ts, ok: Boolean(l.ok), ms: Math.max(0, Math.round(Number(l.ms) || 0)) });
    else if (EVENT_KINDS.has(l.kind)) {
      events.push({
        ts, kind: l.kind, reason: l.reason ? String(l.reason).slice(0, 500) : null,
        durationS: typeof l.durationS === "number" ? l.durationS : null, maintenance: Boolean(l.maintenance),
      });
    }
  }
  return { probes, events };
}

/**
 * Importa os registos do watchdog. O ficheiro é primeiro renomeado (o watchdog volta a criar
 * um novo no minuto seguinte) e só é apagado depois de gravado; se a BD falhar, fica para a
 * próxima vez.
 */
export async function ingestMonitorFiles(dir = monitorDir()): Promise<{ probes: number; events: number }> {
  let names: string[];
  try { names = await readdir(dir); } catch { return { probes: 0, events: 0 }; }
  if (names.includes("events.jsonl")) {
    const pending = `events-${Date.now()}.ingest`;
    await rename(join(dir, "events.jsonl"), join(dir, pending));
    names.push(pending);
    await new Promise((r) => setTimeout(r, 200)); // uma escrita que já tinha o ficheiro aberto acaba
  }
  let probes = 0, events = 0;
  for (const name of names.filter((n) => n.endsWith(".ingest")).sort()) {
    const path = join(dir, name);
    const parsed = parseMonitorLines(await readFile(path, "utf8"));
    await platformTx(async (tx) => {
      if (parsed.probes.length) await tx.insert(serviceProbes).values(parsed.probes).onConflictDoNothing();
      if (parsed.events.length) await tx.insert(serviceEvents).values(parsed.events).onConflictDoNothing();
    });
    await unlink(path);
    probes += parsed.probes.length; events += parsed.events.length;
  }
  return { probes, events };
}

let lastCpu = process.cpuUsage();
let lastAt = Date.now();

/** Uma linha por minuto: memória, CPU, pedidos e erros do minuto, fila do BullMQ. */
export async function sampleMetrics(now = new Date()) {
  const cpu = process.cpuUsage(lastCpu);
  const elapsedMs = Math.max(1, now.getTime() - lastAt);
  lastCpu = process.cpuUsage(); lastAt = now.getTime();
  const mem = process.memoryUsage();
  const c = takeCounters();
  const row = {
    ts: new Date(Math.floor(now.getTime() / MINUTE) * MINUTE),
    uptimeS: Math.round(process.uptime()),
    rssMb: Math.round(mem.rss / 1048576),
    heapMb: Math.round(mem.heapUsed / 1048576),
    cpuPct: Math.round(((cpu.user + cpu.system) / 1000 / elapsedMs) * 1000) / 10,
    requests: c.requests,
    errors5xx: c.errors5xx,
    logErrors: c.logErrors,
    queueWaiting: await queueWaitingCount(),
    errorRoutes: c.errorRoutes,
  };
  await platformTx((tx) => tx.insert(serviceMetrics).values(row).onConflictDoNothing());
  return row;
}

export async function purgeOld(now = new Date()) {
  // Antes de apagar as sondagens antigas, o resumo por dia da página pública (90 dias).
  await (await import("./status-page.service")).rollupDays(now);
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * MINUTE);
  await platformTx(async (tx) => {
    await tx.delete(serviceProbes).where(lt(serviceProbes.ts, cutoff));
    await tx.delete(serviceEvents).where(lt(serviceEvents.ts, cutoff));
    await tx.delete(serviceMetrics).where(lt(serviceMetrics.ts, cutoff));
  });
}

export async function recordStart(reason: string, now = new Date()) {
  await platformTx((tx) => tx.insert(serviceEvents).values({ ts: now, kind: "start", reason }).onConflictDoNothing());
}

/* ───────────── Acções no painel da plataforma (BACKLOG, Fase 15.3) ─────────────
 * Ficam em service_events com kind = 'action'. A API não se reinicia a si própria: deixa
 * MONITOR_DIR/restart-requested e o watchdog (run.sh) reinicia-a no minuto seguinte. A
 * manutenção usa o mesmo ficheiro que `scripts/monitor.sh maintenance`. */
export const logFile = () => process.env.MONITOR_LOG_FILE || join(process.cwd(), "docid-api.log");

export async function recordAction(reason: string, now = new Date()) {
  await platformTx((tx) => tx.insert(serviceEvents).values({ ts: now, kind: "action", reason: reason.slice(0, 500) }).onConflictDoNothing());
}

export async function requestRestart(by: string, dir = monitorDir()) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "restart-requested"), `${new Date().toISOString()} ${by}\n`);
  await recordAction(`reinício pedido no painel (${by})`);
}

/** Estado das cópias de segurança, escrito pelo scripts/backup.sh. */
async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}

async function exists(path: string) {
  try { await readFile(path); return true; } catch { return false; }
}

/** Fim da manutenção em curso, ou null. */
export async function getMaintenanceUntil(dir = monitorDir(), now = new Date()): Promise<string | null> {
  try {
    const until = Number((await readFile(join(dir, "maintenance"), "utf8")).trim()) * 1000;
    return Number.isFinite(until) && until > now.getTime() ? new Date(until).toISOString() : null;
  } catch { return null; }
}

/** minutes > 0 liga a manutenção (alertas silenciados); 0 desliga. */
export async function setMaintenance(minutes: number, by: string, dir = monitorDir(), now = new Date()) {
  await mkdir(dir, { recursive: true });
  const path = join(dir, "maintenance");
  if (minutes > 0) await writeFile(path, `${Math.floor(now.getTime() / 1000) + Math.round(minutes * 60)}\n`);
  else await unlink(path).catch(() => {});
  await recordAction(minutes > 0 ? `manutenção ligada por ${minutes} min (${by})` : `manutenção desligada (${by})`);
  return getMaintenanceUntil(dir, now);
}

/**
 * Últimas linhas do log da API. Lê no máximo 256 KB do fim do ficheiro: ler o log inteiro
 * esbarra no limite de I/O do alojamento (ver run.sh).
 */
export async function readLogTail(maxLines = 200, file = logFile()): Promise<{ lines: string[]; sizeBytes: number }> {
  const MAX = 256 * 1024;
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    const length = Math.min(size, MAX);
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, size - length);
    let lines = buf.toString("utf8").split("\n");
    if (size > length) lines = lines.slice(1); // a primeira linha vem cortada a meio
    lines = lines.filter((l) => l.trim());
    return { lines: lines.slice(-Math.max(1, Math.min(maxLines, 1000))), sizeBytes: size };
  } finally {
    await fh.close();
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Arranca com a API. Desligado nos testes e com MONITOR_ENABLED=false. */
export function startMonitoring() {
  if (timer || process.env.NODE_ENV === "test" || process.env.MONITOR_ENABLED === "false") return;
  void recordStart(`pid ${process.pid}`).catch((err) => logger.warn({ err }, "[MONITOR] falha a registar o arranque"));
  let ticks = 0;
  timer = setInterval(async () => {
    try {
      await sampleMetrics();
      await ingestMonitorFiles();
      if (++ticks % 60 === 1) await purgeOld();
      else if (ticks % 10 === 0) await (await import("./status-page.service")).rollupDays();
    } catch (err) {
      logger.warn({ err }, "[MONITOR] falha na recolha");
    }
  }, MINUTE);
  timer.unref?.();
}

/* ───────────────────────── Estado para o painel ───────────────────────── */

export interface Incident { start: string; end: string | null; durationS: number | null; reason: string | null; maintenance: boolean }

/** Junta cada "down" com o "up" seguinte. */
export function pairIncidents(events: Array<{ ts: Date; kind: string; reason: string | null; durationS: number | null; maintenance: boolean }>): Incident[] {
  const sorted = [...events].sort((a, b) => a.ts.getTime() - b.ts.getTime());
  const out: Incident[] = [];
  let open: Incident | null = null;
  for (const e of sorted) {
    if (e.kind === "down" && !open) {
      open = { start: e.ts.toISOString(), end: null, durationS: null, reason: e.reason, maintenance: e.maintenance };
    } else if (e.kind === "up" && open) {
      open.end = e.ts.toISOString();
      open.durationS = e.durationS ?? Math.round((e.ts.getTime() - new Date(open.start).getTime()) / 1000);
      out.push(open); open = null;
    }
  }
  if (open) out.push(open);
  return out.reverse();
}

export async function getServiceStatus(now = new Date()) {
  const since30 = new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * MINUTE);
  const since24 = new Date(now.getTime() - 24 * 60 * MINUTE);
  return platformTx(async (tx) => {
    const [lastProbe] = await tx.select().from(serviceProbes).orderBy(desc(serviceProbes.ts)).limit(1);
    const uptime = async (from: Date) => {
      const [r] = await tx.select({
        total: sql<number>`count(*)::int`,
        ok: sql<number>`count(*) FILTER (WHERE ${serviceProbes.ok})::int`,
      }).from(serviceProbes).where(gte(serviceProbes.ts, from));
      return r.total ? Math.round((r.ok / r.total) * 100000) / 1000 : null;
    };
    const [lat] = await tx.select({
      p50: sql<number | null>`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${serviceProbes.ms}) FILTER (WHERE ${serviceProbes.ok})`,
      p95: sql<number | null>`percentile_cont(0.95) WITHIN GROUP (ORDER BY ${serviceProbes.ms}) FILTER (WHERE ${serviceProbes.ok})`,
    }).from(serviceProbes).where(gte(serviceProbes.ts, since24));
    const transitions = await tx.select().from(serviceEvents)
      .where(and(gte(serviceEvents.ts, since30), inArray(serviceEvents.kind, ["down", "up"])))
      .orderBy(desc(serviceEvents.ts)).limit(200);
    const restarts = await tx.select().from(serviceEvents)
      .where(inArray(serviceEvents.kind, ["restart", "start"]))
      .orderBy(desc(serviceEvents.ts)).limit(10);
    const actions = await tx.select().from(serviceEvents)
      .where(inArray(serviceEvents.kind, ["action"]))
      .orderBy(desc(serviceEvents.ts)).limit(10);
    const metrics = await tx.select().from(serviceMetrics).orderBy(desc(serviceMetrics.ts)).limit(60);
    const [errs] = await tx.select({
      errors5xx: sql<number>`coalesce(sum(${serviceMetrics.errors5xx}), 0)::int`,
      logErrors: sql<number>`coalesce(sum(${serviceMetrics.logErrors}), 0)::int`,
      requests: sql<number>`coalesce(sum(${serviceMetrics.requests}), 0)::int`,
    }).from(serviceMetrics).where(gte(serviceMetrics.ts, since24));

    const incidents = pairIncidents(transitions);
    const openIncident = incidents.find((i) => i.end === null) ?? null;
    // Sem medição há mais de 3 minutos = o watchdog (ou o servidor) também não está a correr.
    const stale = !lastProbe || now.getTime() - lastProbe.ts.getTime() > 3 * MINUTE;
    return {
      state: stale ? "unknown" : openIncident || !lastProbe.ok ? "down" : "up",
      lastProbe: lastProbe ? { ts: lastProbe.ts.toISOString(), ok: lastProbe.ok, ms: lastProbe.ms } : null,
      since: openIncident?.start ?? null,
      uptime: { last24h: await uptime(since24), last30d: await uptime(since30) },
      latencyMs24h: { p50: lat?.p50 == null ? null : Math.round(Number(lat.p50)), p95: lat?.p95 == null ? null : Math.round(Number(lat.p95)) },
      last24h: errs,
      incidents: incidents.slice(0, 20),
      restarts: restarts.map((r) => ({ ts: r.ts.toISOString(), kind: r.kind, reason: r.reason })),
      actions: actions.map((a) => ({ ts: a.ts.toISOString(), reason: a.reason })),
      maintenanceUntil: await getMaintenanceUntil(monitorDir(), now),
      backup: await readJson(join(monitorDir(), "backup-last.json")),
      restoreTest: await readJson(join(monitorDir(), "restore-test-last.json")),
      restartPending: await exists(join(monitorDir(), "restart-requested")),
      metrics: metrics.reverse().map((m) => ({
        ts: m.ts.toISOString(), rssMb: m.rssMb, cpuPct: m.cpuPct, requests: m.requests,
        errors5xx: m.errors5xx, logErrors: m.logErrors, queueWaiting: m.queueWaiting, errorRoutes: m.errorRoutes,
      })),
    };
  });
}
