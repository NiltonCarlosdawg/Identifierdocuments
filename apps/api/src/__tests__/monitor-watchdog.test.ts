/** scripts/monitor.sh: transições em baixo/em cima, repetição do alerta e manutenção. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "..", "scripts", "monitor.sh");
const alerts: Array<{ topic: string; title: string; message: string; priority: number }> = [];
const ntfy = Bun.serve({
  port: 0,
  async fetch(req) {
    alerts.push(await req.json());
    return new Response("{}");
  },
});

let dir = "";
// Assíncrono: com spawnSync o servidor falso do ntfy não conseguia responder ao curl do script.
const run = async (...args: string[]) => {
  const p = Bun.spawn(["bash", SCRIPT, ...args], {
    stdout: "pipe", stderr: "pipe",
    env: {
      ...process.env, MONITOR_DIR: dir, MONITOR_NAME: "API teste",
      MONITOR_NTFY_URL: `http://127.0.0.1:${ntfy.port}/docid-teste`, MONITOR_REALERT_MIN: "30",
      MONITOR_ALERT_EMAIL: "", SMTP_HOST: "",
    },
  });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  if (code !== 0) throw new Error(err);
  return out;
};
const lines = () => existsSync(join(dir, "events.jsonl"))
  ? readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  : [];
const kinds = () => lines().filter((l) => l.kind !== "probe").map((l) => l.kind);
const state = () => readFileSync(join(dir, "state"), "utf8").trim().split(" ");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "docid-monitor-"));
  alerts.length = 0;
});
afterAll(() => ntfy.stop(true));

describe("monitor.sh observe", async () => {
  test("com a API bem: só a medição, sem eventos nem alertas", async () => {
    await run("observe", "ok", "42", "none");
    expect(lines()).toEqual([expect.objectContaining({ kind: "probe", ok: true, ms: 42 })]);
    expect(alerts).toHaveLength(0);
    expect(state()[0]).toBe("up");
  });

  test("queda: evento down e alerta urgente; no minuto seguinte não repete", async () => {
    await run("observe", "fail", "0", "restart", "processo parado; não arrancou");
    expect(kinds()).toEqual(["restart", "down", "alert"]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ topic: "docid-teste", title: "API teste em baixo", priority: 5 });
    expect(alerts[0].message).toContain("processo parado");

    await run("observe", "fail", "0", "restart", "processo parado; não arrancou");
    expect(alerts).toHaveLength(1);
    expect(kinds()).toEqual(["restart", "down", "alert"]); // as tentativas seguintes não enchem o histórico
  });

  test("continua em baixo: repete o alerta passado o intervalo", async () => {
    await run("observe", "fail", "0", "none", "pendurada");
    const [, since] = state();
    // Simula o último alerta há 31 minutos.
    writeFileSync(join(dir, "state"), `down ${Number(since) - 31 * 60} ${Number(since) - 31 * 60} pendurada\n`);
    await run("observe", "fail", "0", "none", "pendurada");
    expect(alerts.map((a) => a.title)).toEqual(["API teste em baixo", "API teste continua em baixo"]);
    expect(alerts[1].message).toContain("Em baixo há 31 min");
  });

  test("volta: evento up com a duração e alerta de recuperação", async () => {
    await run("observe", "fail", "0", "none", "pendurada");
    const [, since] = state();
    writeFileSync(join(dir, "state"), `down ${Number(since) - 300} ${Number(since) - 300} pendurada\n`);
    await run("observe", "ok", "120", "restart", "pendurada");
    const up = lines().find((l) => l.kind === "up");
    expect(up.durationS).toBeGreaterThanOrEqual(300);
    expect(alerts.at(-1)).toMatchObject({ title: "API teste voltou", priority: 5 });
    expect(alerts.at(-1)!.message).toContain("depois de 5 min em baixo");
    expect(state()[0]).toBe("up");
  });

  test("reinício que resultou no mesmo minuto: evento restart e aviso discreto", async () => {
    await run("observe", "ok", "80", "restart", "processo parado");
    expect(kinds()).toEqual(["restart", "alert"]);
    expect(alerts).toEqual([expect.objectContaining({ title: "API teste reiniciada", priority: 3 })]);
  });

  test("em manutenção: regista os eventos (marcados) mas não envia alertas", async () => {
    expect(await run("maintenance", "on", "30")).toContain("manutenção até");
    await run("observe", "fail", "0", "none", "deploy");
    expect(alerts).toHaveLength(0);
    expect(lines().find((l) => l.kind === "down")).toMatchObject({ maintenance: true });
    expect(await run("maintenance", "off")).toContain("desligada");
    expect(await run("maintenance", "status")).toContain("sem manutenção");
  });

  test("motivos com aspas não partem o JSON", async () => {
    await run("observe", "fail", "0", "none", 'erro "estranho" \\ aqui');
    expect(lines().find((l) => l.kind === "down").reason).toBe('erro "estranho" \\ aqui');
  });
});

afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
