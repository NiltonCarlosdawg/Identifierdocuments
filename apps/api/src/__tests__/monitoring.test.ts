/** Monitorização na API: importação dos registos do watchdog, métricas e GET /platform/status. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gte, sql } from "drizzle-orm";

process.env.PLATFORM_ADMIN_TOKEN = "m".repeat(40);

import { db } from "../db";
import { serviceEvents, serviceMetrics, serviceProbes } from "../db/schema";
import { countRequest, routeKey } from "../lib/metrics";
import {
  getServiceStatus, ingestMonitorFiles, pairIncidents, parseMonitorLines, platformTx, sampleMetrics,
} from "../services/monitoring.service";
import { platformModule } from "../modules/platform.module";

// Datas no futuro distante: não se misturam com outros dados da BD de testes.
const BASE = Date.UTC(2099, 0, 1, 12, 0, 0);
const at = (min: number) => new Date(BASE + min * 60_000).toISOString();
const dir = mkdtempSync(join(tmpdir(), "docid-ingest-"));

const cleanup = () => platformTx(async (tx) => {
  const from = new Date(BASE - 60 * 60_000);
  await tx.delete(serviceProbes).where(gte(serviceProbes.ts, from));
  await tx.delete(serviceEvents).where(gte(serviceEvents.ts, from));
  await tx.delete(serviceMetrics).where(gte(serviceMetrics.ts, from));
});

beforeAll(cleanup);
afterAll(async () => { await cleanup(); rmSync(dir, { recursive: true, force: true }); });

describe("parseMonitorLines e pairIncidents", () => {
  test("separa medições de eventos e ignora linhas cortadas", () => {
    const { probes, events } = parseMonitorLines([
      JSON.stringify({ ts: at(0), kind: "probe", ok: true, ms: 40 }),
      JSON.stringify({ ts: at(1), kind: "down", reason: "processo parado", durationS: null, maintenance: false }),
      '{"ts":"2099-01-01T12:02:00Z","kind":"pro', // escrita a meio
      JSON.stringify({ ts: at(3), kind: "desconhecido" }),
    ].join("\n"));
    expect(probes).toHaveLength(1);
    expect(events).toEqual([expect.objectContaining({ kind: "down", reason: "processo parado" })]);
  });

  test("junta cada down ao up seguinte; um down sem up fica em aberto", () => {
    const e = (min: number, kind: string, durationS: number | null = null) =>
      ({ ts: new Date(at(min)), kind, reason: "x", durationS, maintenance: false });
    const out = pairIncidents([e(10, "up", 300), e(5, "down"), e(20, "down")]);
    expect(out).toEqual([
      expect.objectContaining({ start: at(20), end: null }),
      expect.objectContaining({ start: at(5), end: at(10), durationS: 300 }),
    ]);
  });

  test("os 5xx agrupam por rota, sem ids", () => {
    expect(routeKey("get", "/documents/123e4567-e89b-12d3-a456-426614174000/versions")).toBe("GET /documents/:id/versions");
    expect(routeKey("post", "/identifiers/42")).toBe("POST /identifiers/:n");
  });
});

describe("importação e estado", () => {
  test("importa o events.jsonl do watchdog, apaga-o e GET /platform/status mostra o incidente", async () => {
    const lines = [
      { ts: at(0), kind: "probe", ok: true, ms: 40 },
      { ts: at(1), kind: "probe", ok: false, ms: 0 },
      { ts: at(1), kind: "restart", reason: "processo parado", durationS: null, maintenance: false },
      { ts: at(1), kind: "down", reason: "processo parado", durationS: null, maintenance: false },
      { ts: at(4), kind: "probe", ok: true, ms: 60 },
      { ts: at(4), kind: "up", reason: "processo parado", durationS: 180, maintenance: false },
    ];
    writeFileSync(join(dir, "events.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

    expect(await ingestMonitorFiles(dir)).toEqual({ probes: 3, events: 3 });
    expect(readdirSync(dir)).toEqual([]);
    expect(await ingestMonitorFiles(dir)).toEqual({ probes: 0, events: 0 }); // nada pendente

    const status = await getServiceStatus(new Date(at(5)));
    expect(status.state).toBe("up");
    expect(status.lastProbe).toMatchObject({ ok: true, ms: 60 });
    expect(status.uptime.last24h).toBeCloseTo(66.667, 2);
    expect(status.incidents[0]).toMatchObject({ start: at(1), end: at(4), durationS: 180, reason: "processo parado" });
    expect(status.restarts[0]).toMatchObject({ kind: "restart", reason: "processo parado" });

    // 10 minutos sem medições: o watchdog (ou o servidor) também parou.
    expect((await getServiceStatus(new Date(at(15)))).state).toBe("unknown");

    const res = await platformModule.handle(new Request("http://localhost/platform/status", {
      headers: { "x-platform-admin-token": process.env.PLATFORM_ADMIN_TOKEN! },
    }));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toHaveProperty("uptime");

    const noToken = await platformModule.handle(new Request("http://localhost/platform/status"));
    expect(noToken.status).toBe(401);
  });

  test("métricas por minuto: memória, pedidos e 5xx por rota do minuto que acabou", async () => {
    countRequest("GET", "/documents", 200);
    countRequest("POST", "/documents/attach", 500);
    const row = await sampleMetrics(new Date(at(30)));
    expect(row.requests).toBe(2);
    expect(row.errors5xx).toBe(1);
    expect(row.errorRoutes).toEqual({ "POST /documents/attach": 1 });
    expect(row.rssMb).toBeGreaterThan(0);
    const next = await sampleMetrics(new Date(at(31)));
    expect(next.requests).toBe(0); // os contadores recomeçam
  });

  test("RLS: sem o GUC da plataforma as tabelas não mostram nada nem aceitam escritas", async () => {
    // Os testes ligam como superutilizador (ignora o RLS): verificar com um papel como o de produção.
    const ROLE = "docid_monitor_rls_test";
    await db.execute(sql.raw(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${ROLE}') THEN CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF;
    END $$;`));
    await db.execute(sql.raw(`GRANT USAGE ON SCHEMA public TO ${ROLE}; GRANT SELECT, INSERT ON service_probes TO ${ROLE}`));
    const asApp = <T>(fn: (tx: typeof db) => Promise<T>, platform = false) => db.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL ROLE ${ROLE}`));
      if (platform) await tx.execute(sql`SELECT set_config('app.platform_admin', 'on', true)`);
      return fn(tx as unknown as typeof db);
    });
    const from = new Date(BASE - 60_000);
    expect(await asApp((tx) => tx.select().from(serviceProbes).where(gte(serviceProbes.ts, from)))).toHaveLength(0);
    await expect(asApp((tx) => tx.insert(serviceProbes).values({ ts: new Date(at(50)), ok: true, ms: 1 }))).rejects.toThrow();
    expect((await asApp((tx) => tx.select().from(serviceProbes).where(gte(serviceProbes.ts, from)), true)).length).toBeGreaterThan(0);
  });
});
