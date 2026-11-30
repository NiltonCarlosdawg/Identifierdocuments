/** QR, semana 5: falhas contadas por motivo, alerta de chave roubada e entrega pelo monitor.sh. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { qrVerifyFailures, signingKeys } from "../db/schema";
import { issueQr, resetSigningKeyCache, signingKeyFromPem } from "../services/qr.service";
import { resetTrustCache, verifyPublic } from "../services/qr-verify.service";
import { platformTx } from "../services/monitoring.service";
import { failureReason, raisePlatformAlert } from "../services/qr-security.service";

const dir = mkdtempSync(join(tmpdir(), "docid-qrsec-"));
const keyFile = join(dir, "qr-signing.pem");
const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const key = signingKeyFromPem(pem);
// Datas de 2032: não se misturam com contagens reais.
const NOW = new Date("2032-03-10T10:00:00Z");
const DAY = "2032-03-10";
const alertFiles = () => existsSync(join(dir, "monitor", "api-alerts")) ? readdirSync(join(dir, "monitor", "api-alerts")).filter((f) => f.endsWith(".alert")) : [];
const counts = async () => Object.fromEntries((await platformTx((tx) => tx.select().from(qrVerifyFailures).where(eq(qrVerifyFailures.day, DAY)))).map((r) => [r.reason, r.count]));

beforeAll(async () => {
  writeFileSync(keyFile, pem);
  process.env.QR_SIGNING_KEY_FILE = keyFile;
  delete process.env.QR_SIGNING_KEY_PASSPHRASE;
  process.env.MONITOR_DIR = join(dir, "monitor");
  process.env.QR_FORGERY_ALERT_THRESHOLD = "3";
  resetSigningKeyCache();
  // A chave entra na lista de confiança (sem reformar as outras chaves desta base de dados).
  await db.insert(signingKeys).values({ kid: key.kid, publicJwk: key.publicKey.export({ format: "jwk" }) as any }).onConflictDoNothing();
  resetTrustCache();
});

afterAll(async () => {
  await platformTx((tx) => tx.delete(qrVerifyFailures).where(eq(qrVerifyFailures.day, DAY)));
  await db.delete(signingKeys).where(eq(signingKeys.kid, key.kid));
  rmSync(dir, { recursive: true, force: true });
  delete process.env.MONITOR_DIR; delete process.env.QR_FORGERY_ALERT_THRESHOLD;
});

describe("verificações falhadas", () => {
  test("motivos do checkQr", () => {
    expect(failureReason("format")).toBe("malformed");
    expect(failureReason("bad_claims")).toBe("malformed");
    expect(failureReason("bad_signature")).toBe("bad_signature");
    expect(failureReason("unknown_key")).toBe("unknown_key");
  });

  test("assinatura válida fora do registo: contada e alerta urgente, uma vez por hora", async () => {
    // Um QR assinado com a nossa chave mas que nunca foi emitido (como faria quem a roubasse).
    const forged = issueQr({ identifier: "MV-FAT-2032-0310-999", orgId: "2b2f1f84-fd6a-4b09-b461-75919c6655b8", orgName: "Mil Vendas, Lda", category: "FAT", issueDate: DAY, issuedAt: NOW }, key);
    expect((await verifyPublic({ qr: forged.url }, NOW)).status).toBe("invalid");
    expect((await verifyPublic({ qr: forged.url }, new Date(NOW.getTime() + 60_000))).status).toBe("invalid");
    expect((await counts()).not_registered).toBe(2);
    const files = alertFiles();
    expect(files).toHaveLength(1); // o segundo, no mesmo minuto, não repete
    const [level, title, body] = readFileSync(join(dir, "monitor", "api-alerts", files[0]), "utf8").split("\n");
    expect(level).toBe("urgent");
    expect(title).toBe("QR: assinatura válida fora do registo");
    expect(body).toContain(key.kid);
    expect(body).toContain("MV-FAT-2032-0310-999");
  });

  test("assinaturas inválidas: um alerta quando passam o limite do dia", async () => {
    // Um falsificador sem a chave: assina com outra e põe o identificador (kid) da nossa.
    const other = signingKeyFromPem(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string);
    const fake = issueQr({ identifier: "MV-REC-2032-0310-001", orgId: "2b2f1f84-fd6a-4b09-b461-75919c6655b8", orgName: "Mil Vendas, Lda", category: "REC", issueDate: DAY, issuedAt: NOW }, { ...other, kid: key.kid, kidBytes: key.kidBytes } as any);
    const before = alertFiles().length;
    for (let n = 0; n < 4; n++) expect((await verifyPublic({ qr: fake.url }, NOW)).status).toBe("invalid");
    await verifyPublic({ qr: "DID1:lixo" }, NOW);
    const c = await counts();
    expect(c.bad_signature).toBe(4);
    expect(c.malformed).toBe(1);
    expect(alertFiles().length).toBe(before + 1); // só ao chegar ao limite (3), não a cada falha
  });
});

describe("entrega pelo monitor.sh", () => {
  const SCRIPT = join(import.meta.dir, "..", "..", "scripts", "monitor.sh");
  const ntfy: any[] = [];
  const srv = Bun.serve({ port: 0, async fetch(req) { ntfy.push(await req.json()); return new Response("{}"); } });
  const run = async (mdir: string, ...args: string[]) => {
    const p = Bun.spawn(["bash", SCRIPT, ...args], { stdout: "pipe", stderr: "pipe", env: {
      ...process.env, MONITOR_DIR: mdir, MONITOR_NTFY_URL: `http://127.0.0.1:${srv.port}/t`, MONITOR_ALERT_EMAIL: "", SMTP_HOST: "",
      MONITOR_TELEGRAM_BOT_TOKEN: "", MONITOR_TELEGRAM_CHAT_ID: "",
    } });
    await p.exited;
  };
  afterAll(() => srv.stop(true));

  test("envia e apaga; em manutenção espera", async () => {
    const mdir = mkdtempSync(join(tmpdir(), "docid-mon-"));
    await raisePlatformAlert("urgent", "QR: assinatura válida fora do registo", "chave xyz", mdir);
    await run(mdir, "maintenance", "on", "10");
    await run(mdir, "observe", "ok", "40", "none");
    expect(ntfy).toHaveLength(0);
    expect(readdirSync(join(mdir, "api-alerts")).filter((f) => f.endsWith(".alert"))).toHaveLength(1);
    await run(mdir, "maintenance", "off");
    await run(mdir, "observe", "ok", "40", "none");
    expect(ntfy).toHaveLength(1);
    expect(ntfy[0]).toMatchObject({ title: "QR: assinatura válida fora do registo", message: "chave xyz", priority: 5 });
    expect(readdirSync(join(mdir, "api-alerts")).filter((f) => f.endsWith(".alert"))).toHaveLength(0);
    rmSync(mdir, { recursive: true, force: true });
  });
});
