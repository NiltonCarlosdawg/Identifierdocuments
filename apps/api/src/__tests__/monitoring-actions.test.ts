/** Acções no painel da plataforma: reinício pelo watchdog, manutenção e fim do log (BACKLOG 15.3). */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, gte } from "drizzle-orm";

const dir = mkdtempSync(join(tmpdir(), "docid-actions-"));
process.env.PLATFORM_ADMIN_TOKEN = "a".repeat(40);
process.env.MONITOR_DIR = dir;
process.env.MONITOR_LOG_FILE = join(dir, "docid-api.log");

import { serviceEvents } from "../db/schema";
import { platformTx, readLogTail } from "../services/monitoring.service";
import { platformModule } from "../modules/platform.module";

const started = new Date();
const call = (path: string, init: RequestInit = {}, token = process.env.PLATFORM_ADMIN_TOKEN!) =>
  platformModule.handle(new Request(`http://localhost${path}`, {
    ...init, headers: { "content-type": "application/json", "x-platform-admin-token": token },
  }));
const actions = () => platformTx((tx) => tx.select().from(serviceEvents)
  .where(and(eq(serviceEvents.kind, "action"), gte(serviceEvents.ts, started))));

beforeAll(() => {
  const lines = Array.from({ length: 300 }, (_, i) => JSON.stringify({ level: 30, msg: `linha ${i}` }));
  writeFileSync(process.env.MONITOR_LOG_FILE!, lines.join("\n") + "\n");
});
afterAll(async () => {
  await platformTx((tx) => tx.delete(serviceEvents).where(and(eq(serviceEvents.kind, "action"), gte(serviceEvents.ts, started))));
  rmSync(dir, { recursive: true, force: true });
});

describe("acções do painel", () => {
  test("sem token da plataforma: 401", async () => {
    expect((await call("/platform/service/restart", { method: "POST" }, "errado".repeat(8))).status).toBe(401);
    expect(existsSync(join(dir, "restart-requested"))).toBe(false);
  });

  test("reiniciar: deixa o pedido ao watchdog, regista a acção e o estado mostra-o", async () => {
    const res = await call("/platform/service/restart", { method: "POST" });
    expect(res.status).toBe(200);
    expect(readFileSync(join(dir, "restart-requested"), "utf8")).toContain("IP");
    expect((await actions()).map((a) => a.reason)).toContainEqual(expect.stringContaining("reinício pedido no painel"));
    const status = (await (await call("/platform/status")).json()).data;
    expect(status.restartPending).toBe(true);
    expect(status.actions[0].reason).toContain("reinício");
  });

  test("manutenção: liga com o mesmo ficheiro do monitor.sh e desliga com 0", async () => {
    const on = (await (await call("/platform/service/maintenance", { method: "POST", body: JSON.stringify({ minutes: 60 }) })).json()).data;
    const mins = (new Date(on.maintenanceUntil).getTime() - Date.now()) / 60_000;
    expect(mins).toBeGreaterThan(59);
    expect(Number(readFileSync(join(dir, "maintenance"), "utf8"))).toBeGreaterThan(Date.now() / 1000);
    const off = (await (await call("/platform/service/maintenance", { method: "POST", body: JSON.stringify({ minutes: 0 }) })).json()).data;
    expect(off.maintenanceUntil).toBeNull();
    expect(existsSync(join(dir, "maintenance"))).toBe(false);
  });

  test("log: só as últimas linhas, e a consulta fica registada", async () => {
    const res = await call("/platform/service/log?lines=5");
    const { lines } = (await res.json()).data;
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)).toContain("linha 299");
    expect((await actions()).map((a) => a.reason)).toContainEqual(expect.stringContaining("log consultado"));
  });

  test("readLogTail num ficheiro maior do que 256 KB devolve linhas inteiras", async () => {
    const big = join(dir, "big.log");
    writeFileSync(big, Array.from({ length: 5000 }, (_, i) => `{"n":${i},"pad":"${"x".repeat(80)}"}`).join("\n") + "\n");
    const { lines } = await readLogTail(1000, big);
    for (const l of lines) expect(() => JSON.parse(l)).not.toThrow();
    expect(lines.at(-1)).toContain('"n":4999');
  });
});
