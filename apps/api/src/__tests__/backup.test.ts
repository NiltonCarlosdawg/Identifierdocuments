/** Cópias de segurança: scripts/backup.sh contra a base de dados de testes, e a política 0036. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";

const API = join(import.meta.dir, "..", "..");
const DB_URL = process.env.DATABASE_URL!;
const SCRATCH_DB = `docid_bk_${Date.now().toString(36)}`;
const scratchUrl = DB_URL.replace(/\/[^/?]+(\?|$)/, `/${SCRATCH_DB}$1`);
const admin = postgres(DB_URL, { max: 1 });
const hasPgTools = Bun.spawnSync(["bash", "-c", "command -v pg_dump && command -v pg_restore && command -v gpg"]).exitCode === 0;

let app = "";
/** Como em produção: a base de dados de reposição é sempre criada vazia. */
const freshScratch = async () => {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
  await admin.unsafe(`CREATE DATABASE ${SCRATCH_DB}`);
};
const writeEnv = (pass: string) => writeFileSync(join(app, ".env"),
  `DATABASE_URL=${DB_URL}\nBACKUP_PASSPHRASE=${pass}\nUPLOAD_DIR=./uploads\n`);
const run = async (args: string[], env: Record<string, string> = {}) => {
  const p = Bun.spawn(["bash", join(app, "scripts", "backup.sh"), ...args], {
    env: { ...process.env, BACKUP_APP_DIR: app, MONITOR_NTFY_URL: "", MONITOR_ALERT_EMAIL: "", MONITOR_TELEGRAM_BOT_TOKEN: "", ...env },
    stdout: "pipe", stderr: "pipe",
  });
  const [code, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
  return { code, err };
};

beforeAll(async () => {
  app = mkdtempSync(join(tmpdir(), "docid-backup-"));
  mkdirSync(join(app, "scripts")); mkdirSync(join(app, "uploads"));
  for (const f of ["backup.sh", "b2.py", "monitor.sh"]) cpSync(join(API, "scripts", f), join(app, "scripts", f));
  writeFileSync(join(app, "uploads", "contrato.pdf"), "pdf de teste");
  mkdirSync(join(app, "keys")); writeFileSync(join(app, "keys", "qr-signing.pem"), "chave de teste");
  writeEnv("palavra-passe-de-teste");
});

afterAll(async () => {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
  await admin.end();
  rmSync(app, { recursive: true, force: true });
});

describe("política de leitura das cópias (migração 0036)", () => {
  test("todas as tabelas com RLS têm a política backup_read, só de leitura", async () => {
    const missing = await admin<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c
      WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND c.relrowsecurity
        AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.tablename = c.relname AND p.policyname = 'backup_read' AND p.cmd = 'SELECT')`;
    // Uma tabela nova com RLS precisa da política, senão o pg_dump das cópias falha.
    expect(missing.map((r) => r.relname)).toEqual([]);
  });
});

describe.skipIf(!hasPgTools)("scripts/backup.sh", () => {
  test("run: cópia encriptada, verificada, e o estado fica registado", async () => {
    const r = await run(["run"]);
    expect(r.err).toContain("ok: docid-");
    expect(r.code).toBe(0);
    const files = readdirSync(join(app, "backups")).filter((f) => f.endsWith(".tar.gpg"));
    expect(files).toHaveLength(1);
    // Encriptado: nem o nome da tabela nem o ficheiro enviado aparecem em claro.
    const raw = readFileSync(join(app, "backups", files[0])).toString("latin1");
    expect(raw).not.toContain("organizations");
    expect(raw).not.toContain("pdf de teste");
    expect(raw).not.toContain("chave de teste");
    const last = JSON.parse(readFileSync(join(app, "monitor", "backup-last.json"), "utf8"));
    expect(last).toMatchObject({ file: files[0], offsite: false });
  }, 120_000);

  test("restore-test: repõe numa base de dados vazia e as linhas batem certo", async () => {
    await freshScratch();
    const r = await run(["restore-test"], { BACKUP_RESTORE_URL: scratchUrl });
    expect(r.err).toContain("teste de reposição ok");
    expect(r.code).toBe(0);
    const res = JSON.parse(readFileSync(join(app, "monitor", "restore-test-last.json"), "utf8"));
    expect(res.tables).toBeGreaterThan(20);
    expect(res.rows).toBeGreaterThan(0);
  }, 120_000);

  test("com a palavra-passe errada, o teste falha (e alertaria)", async () => {
    await freshScratch();
    writeEnv("errada");
    try {
      const r = await run(["restore-test"], { BACKUP_RESTORE_URL: scratchUrl });
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("não abre com a BACKUP_PASSPHRASE");
    } finally {
      writeEnv("palavra-passe-de-teste");
    }
  }, 120_000);

  test("guarda só as últimas BACKUP_KEEP_LOCAL cópias", async () => {
    for (let i = 0; i < 2; i++) { await Bun.sleep(1100); expect((await run(["run"], { BACKUP_KEEP_LOCAL: "2" })).code).toBe(0); }
    expect(readdirSync(join(app, "backups")).filter((f) => f.endsWith(".tar.gpg"))).toHaveLength(2);
    expect(existsSync(join(app, "backups", "backup.log"))).toBe(true);
  }, 120_000);
});
