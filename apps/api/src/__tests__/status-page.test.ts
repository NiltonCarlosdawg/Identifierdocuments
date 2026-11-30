/** Página pública do estado do serviço: resumo por dia, manutenção e 90 dias (datas de 2031 para não tocar em dados reais). */
import { afterAll, describe, expect, test } from "bun:test";
import { and, gte, lte } from "drizzle-orm";
import { db } from "../db";
import { serviceDaily, serviceEvents, serviceProbes } from "../db/schema";
import { platformTx } from "../services/monitoring.service";
import { buildPublicStatus, dayOf, rollup, rollupDays, uptimeOf } from "../services/status-page.service";
import { publicModule } from "../modules/public.module";

const NOW = new Date("2031-01-15T10:00:00Z"); // 11:00 em Luanda
const at = (iso: string) => new Date(iso);

afterAll(async () => {
  await platformTx(async (tx) => {
    await tx.delete(serviceProbes).where(and(gte(serviceProbes.ts, at("2030-12-01T00:00:00Z")), lte(serviceProbes.ts, at("2031-02-01T00:00:00Z"))));
    await tx.delete(serviceEvents).where(and(gte(serviceEvents.ts, at("2030-12-01T00:00:00Z")), lte(serviceEvents.ts, at("2031-02-01T00:00:00Z"))));
    await tx.delete(serviceDaily).where(and(gte(serviceDaily.day, "2030-10-01"), lte(serviceDaily.day, "2031-02-01")));
  });
});

describe("regras puras", () => {
  test("dia de Luanda, manutenção não conta, quebras por dia", () => {
    expect(dayOf(at("2031-01-14T23:30:00Z"))).toBe("2031-01-15"); // já é dia 15 em Luanda
    const probes = [
      { ts: at("2031-01-14T09:00:00Z"), ok: true, ms: 120 },
      { ts: at("2031-01-14T09:01:00Z"), ok: false, ms: 0 }, // quebra real
      { ts: at("2031-01-14T09:02:00Z"), ok: false, ms: 0 },
      { ts: at("2031-01-14T20:00:00Z"), ok: false, ms: 0 }, // manutenção anunciada
      { ts: at("2031-01-14T20:05:00Z"), ok: true, ms: 80 },
    ];
    const incidents = [
      { start: "2031-01-14T09:01:00Z", end: "2031-01-14T09:03:00Z", maintenance: false },
      { start: "2031-01-14T19:59:00Z", end: "2031-01-14T20:04:00Z", maintenance: true },
    ];
    expect(rollup(probes, incidents, NOW)).toEqual([
      { day: "2031-01-14", probes: 5, ok: 2, downMinutes: 2, incidents: 1, maintenanceMinutes: 1, p50Ms: 120 },
    ]);
    expect(uptimeOf(1440, 0)).toBe(100);
    expect(uptimeOf(1440, 14)).toBe(99.028);
    expect(uptimeOf(0, 0)).toBeNull();
  });
});

describe("com a base de dados", () => {
  test("resumo guardado, hoje ao vivo, 90 dias e a rota pública", async () => {
    // Dia 13 (Luanda): 6 h a cada 10 min, tudo bem. Dia 14: uma quebra de 30 min. Hoje: no ar.
    const probes: Array<{ ts: Date; ok: boolean; ms: number }> = [];
    for (let m = 0; m < 360; m += 10) probes.push({ ts: new Date(Date.parse("2031-01-13T08:00:00Z") + m * 60_000), ok: true, ms: 100 });
    for (let m = 0; m < 60; m++) probes.push({ ts: new Date(Date.parse("2031-01-14T08:00:00Z") + m * 60_000), ok: !(m >= 10 && m < 40), ms: 90 });
    for (let m = 0; m < 30; m++) probes.push({ ts: new Date(Date.parse("2031-01-15T09:30:00Z") + m * 60_000), ok: true, ms: 70 });
    probes.push({ ts: at("2031-01-15T09:58:00Z"), ok: true, ms: 75 });
    await platformTx(async (tx) => {
      await tx.insert(serviceProbes).values(probes).onConflictDoNothing();
      await tx.insert(serviceEvents).values([
        { ts: at("2031-01-14T08:10:00Z"), kind: "down", reason: "segredo interno: pool esgotada", maintenance: false },
        { ts: at("2031-01-14T08:40:00Z"), kind: "up", durationS: 1800, maintenance: false },
      ]).onConflictDoNothing();
      // Um dia antigo, já sem sondagens (mais de 30 dias), só com o resumo.
      await tx.insert(serviceDaily).values({ day: "2030-11-20", probes: 1440, ok: 1430, downMinutes: 10, incidents: 1 }).onConflictDoNothing();
    });

    expect(await rollupDays(NOW)).toBeGreaterThanOrEqual(2);
    const s = await platformTx((tx) => buildPublicStatus(tx, NOW));
    expect(s.state).toBe("operational");
    expect(s.days).toHaveLength(90);
    expect(s.days.at(-1)!.day).toBe("2031-01-15");
    const byDay = Object.fromEntries(s.days.map((d) => [d.day, d]));
    expect(byDay["2031-01-13"]).toMatchObject({ uptime: 100, downMinutes: 0, incidents: 0 });
    expect(byDay["2031-01-14"]).toMatchObject({ uptime: 50, downMinutes: 30, incidents: 1 });
    expect(byDay["2030-11-20"].uptime).toBe(99.306);
    expect(byDay["2030-11-10"].uptime).toBeNull(); // sem dados
    expect(s.incidents[0]).toMatchObject({ start: "2031-01-14T08:10:00.000Z", durationMinutes: 30, maintenance: false });
    expect(JSON.stringify(s)).not.toContain("segredo"); // os motivos internos nunca saem

    // Sem sondagens recentes: "unknown"; em manutenção: "maintenance".
    expect((await platformTx((tx) => buildPublicStatus(tx, at("2031-01-15T12:00:00Z")))).state).toBe("unknown");
    expect((await platformTx((tx) => buildPublicStatus(tx, NOW, NOW.getTime() + 600_000)))).toMatchObject({ state: "maintenance" });

    const res = await publicModule.handle(new Request("http://localhost/public/status"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect((await res.json()).data.days).toHaveLength(90);
  });
});
