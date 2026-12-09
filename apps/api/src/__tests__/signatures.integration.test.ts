/** Assinatura electrónica (0053): pedido, ordem, hashes, certificado, recusa e expiração. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import Elysia from "elysia";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import {
  auditLogs, categories, documentVersions, documents, identifiers, organizations, plans, sectors, signatureRequests, signatureSigners, users,
} from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { signaturesModule } from "../modules/signatures.module";
import { hashPassword } from "../lib/password";
import {
  completionRecordHash, expireSignatureRequests, signerRecordHash, signatureExpired,
} from "../services/signature.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
const emails = { owner: `sg-o-${tag}@test.com`, one: `sg-1-${tag}@test.com`, two: `sg-2-${tag}@test.com` };
let orgId = "", documentId = "", versionId = "", planId = "";
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule).use(signaturesModule);

async function call(path: string, opts: { method?: string; token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = { "user-agent": "bun-test" };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers, body }));
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("application/pdf")) return { status: res.status, pdf: new Uint8Array(await res.arrayBuffer()) };
  return { status: res.status, json: await res.json().catch(() => null) };
}

const login = async (email: string) => (await call("/auth/login", { method: "POST", json: { email, password } })).json.data.token as string;

beforeAll(async () => {
  const [plan] = await db.insert(plans).values({
    name: `Assinatura ${tag}`, price: 0, maxUsers: 10, monthlyOnlineIdentifiers: 100, offlineBudgetPerMachine: 10,
  }).returning();
  planId = plan.id;
  const [org] = await db.insert(organizations).values({ name: `Assinatura ${tag}`, slug: `sg-${tag}`, identifierPrefix: "SG", planId }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  await withTenant(orgId, async (tx) => {
    const [sector] = await tx.insert(sectors).values({ tenantId: orgId, name: "Jurídico", code: "JUR" }).returning();
    const past = new Date(Date.now() - 60_000);
    for (const [key, email] of Object.entries(emails)) {
      const [u] = await tx.insert(users).values({
        tenantId: orgId, sectorId: sector.id, email, passwordHash: hash, fullName: `Pessoa ${key.toUpperCase()}`, tokensValidAfter: past,
      }).returning();
      ids[key] = u.id;
    }
    const [cat] = await tx.insert(categories).values({
      id: `sg-cat-${tag}`, name: "Contratos", group: "comercial", prefix: `SG${tag.slice(-5).toUpperCase()}`,
    }).returning();
    const [ident] = await tx.insert(identifiers).values({
      tenantId: orgId, sectorId: sector.id, categoryId: cat.id, identifier: `SG-CTR-2026-1208-001`, sequence: 1,
      status: "attached", createdBy: ids.owner,
    }).returning();
    const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: ident.id, kind: "primary", uploadedBy: ids.owner }).returning();
    documentId = doc.id;
    const [version] = await tx.insert(documentVersions).values({
      tenantId: orgId, documentId: doc.id, version: 1, filename: "contrato.pdf", mimeType: "application/pdf",
      filePath: "/tmp/contrato.pdf", fileSize: 10, isCurrent: true, uploadedBy: ids.owner,
      sha256: createHash("sha256").update("contrato").digest("hex"),
    }).returning();
    versionId = version.id;
  });
  tokens.owner = await login(emails.owner);
  tokens.one = await login(emails.one);
  tokens.two = await login(emails.two);
}, 30_000);

afterAll(async () => {
  await withTenant(orgId, (tx) => tx.delete(signatureSigners).where(eq(signatureSigners.tenantId, orgId)));
  await withTenant(orgId, (tx) => tx.delete(signatureRequests).where(eq(signatureRequests.tenantId, orgId)));
  await db.update(plans).set({ active: false }).where(eq(plans.id, planId));
});

const newRequest = (signers: string[], extra: Record<string, unknown> = {}) =>
  call(`/documents/${documentId}/signatures`, {
    method: "POST", token: tokens.owner,
    json: { title: "Contrato de prestação de serviços", signerUserIds: signers, expiresInDays: 7, ...extra },
  });

describe("pedido de assinatura", () => {
  test("o dono pede em sequência e os hashes ficam definidos no pedido", async () => {
    const r = await newRequest([ids.one, ids.two]);
    expect(r.status).toBe(200);
    expect(r.json.data.status).toBe("pending");
    expect(r.json.data.versionId).toBe(versionId);
    expect(r.json.data.documentSha256).toHaveLength(64);
    expect(r.json.data.signers.map((s: any) => s.orderIndex)).toEqual([0, 1]);

    const audit = await withTenant(orgId, (tx) => tx.select().from(auditLogs).where(and(
      eq(auditLogs.tenantId, orgId), eq(auditLogs.resourceId, r.json.data.id), eq(auditLogs.action, "SIGNATURE_REQUESTED"),
    )));
    expect(audit).toHaveLength(1);
  });

  test("quem não faz parte nem gere o documento não pode pedir assinaturas", async () => {
    const r = await call(`/documents/${documentId}/signatures`, {
      method: "POST", token: tokens.one,
      json: { title: "Outro", signerUserIds: [ids.two] },
    });
    expect(r.status).toBe(403);
  });

  test("um pedido sem assinantes é recusado", async () => {
    const r = await newRequest([]);
    expect(r.status).toBe(422); // validação do corpo
  });
});

describe("assinatura", () => {
  let requestId = "";

  test("assinante posterior não pode assinar antes do primeiro", async () => {
    requestId = (await newRequest([ids.one, ids.two])).json.data.id;
    const r = await call(`/signatures/${requestId}/sign`, {
      method: "POST", token: tokens.two, json: { kind: "typed", signatureData: "Pessoa TWO", consent: true },
    });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe("OUT_OF_ORDER");
  });

  test("nome escrito tem de corresponder ao perfil e o consentimento é obrigatório", async () => {
    const wrong = await call(`/signatures/${requestId}/sign`, {
      method: "POST", token: tokens.one, json: { kind: "typed", signatureData: "Outra Pessoa", consent: true },
    });
    expect(wrong.status).toBe(400);
    expect(wrong.json.error.code).toBe("NAME_MISMATCH");

    const noConsent = await call(`/signatures/${requestId}/sign`, {
      method: "POST", token: tokens.one, json: { kind: "typed", signatureData: "Pessoa ONE", consent: false },
    });
    expect(noConsent.status).toBe(400);
    expect(noConsent.json.error.code).toBe("CONSENT_REQUIRED");
  });

  test("a primeira assinatura fica registada com hash e não conclui o pedido", async () => {
    const r = await call(`/signatures/${requestId}/sign`, {
      method: "POST", token: tokens.one, json: { kind: "typed", signatureData: "  pessoa one ", consent: true },
    });
    expect(r.status).toBe(200);
    expect(r.json.data.completed).toBe(false);
    expect(r.json.data.recordHash).toHaveLength(64);

    const [row] = await withTenant(orgId, (tx) => tx.select().from(signatureSigners).where(and(
      eq(signatureSigners.requestId, requestId), eq(signatureSigners.userId, ids.one),
    )));
    expect(row.status).toBe("signed");
    expect(row.signerIp).toBeTruthy();
    expect(row.signerAgent).toBe("bun-test");
    expect(row.signatureKind).toBe("typed");
  });

  test("o certificado só existe no fim", async () => {
    const r = await call(`/signatures/${requestId}/certificate`, { token: tokens.owner });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe("NOT_COMPLETED");
  });

  test("a última assinatura conclui o pedido e o certificado é um PDF com os hashes", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const r = await call(`/signatures/${requestId}/sign`, {
      method: "POST", token: tokens.two, json: { kind: "drawn", signatureData: png, consent: true },
    });
    expect(r.status).toBe(200);
    expect(r.json.data.completed).toBe(true);

    const [request] = await withTenant(orgId, (tx) => tx.select().from(signatureRequests).where(eq(signatureRequests.id, requestId)));
    expect(request.status).toBe("completed");
    expect(request.completionHash).toHaveLength(64);
    expect(request.completedAt).toBeTruthy();

    const signers = await withTenant(orgId, (tx) => tx.select().from(signatureSigners).where(eq(signatureSigners.requestId, requestId)));
    const expected = completionRecordHash({
      requestId, documentId, documentSha256: request.documentSha256!, completedAt: request.completedAt!.toISOString(),
      signers: signers.map((s) => ({ signerId: s.userId, orderIndex: s.orderIndex, recordHash: s.recordHash! })),
    });
    expect(request.completionHash).toBe(expected);

    const cert = await call(`/signatures/${requestId}/certificate`, { token: tokens.owner });
    expect(cert.status).toBe(200);
    const text = Buffer.from(cert.pdf!).toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("Certificado de assinatura");
    expect(text).toContain(request.completionHash!);
    expect(text).toContain("Pessoa TWO");
  });

  test("o registo canónico muda se o IP, a hora ou o desenho mudarem", () => {
    const base = {
      requestId: "r", documentId: "d", documentSha256: "abc", signerId: "s", name: "Ana", email: "a@b.c",
      orderIndex: 0, signedAt: "2026-12-08T10:00:00.000Z", ip: "1.1.1.1", agent: "x", kind: "typed" as const,
      signatureData: "Ana", consentText: "li",
    };
    const h = signerRecordHash(base);
    expect(h).toBe(signerRecordHash({ ...base }));
    expect(signerRecordHash({ ...base, ip: "2.2.2.2" })).not.toBe(h);
    expect(signerRecordHash({ ...base, signedAt: "2026-12-08T10:00:01.000Z" })).not.toBe(h);
    expect(signerRecordHash({ ...base, signatureData: "Ana Silva" })).not.toBe(h);
  });

  test("depois de concluído já ninguém assina nem cancela", async () => {
    const sign = await call(`/signatures/${requestId}/sign`, {
      method: "POST", token: tokens.two, json: { kind: "typed", signatureData: "Pessoa TWO", consent: true },
    });
    expect(sign.status).toBe(400);
    const cancel = await call(`/signatures/${requestId}/cancel`, { method: "POST", token: tokens.owner });
    expect(cancel.status).toBe(400);
  });
});

describe("recusa, cancelamento e expiração", () => {
  test("um assinante recusa e o pedido fecha com motivo", async () => {
    const requestId = (await newRequest([ids.one, ids.two])).json.data.id;
    const r = await call(`/signatures/${requestId}/decline`, {
      method: "POST", token: tokens.one, json: { reason: "Valor errado na cláusula 4" },
    });
    expect(r.status).toBe(200);
    const [signer] = await withTenant(orgId, (tx) => tx.select().from(signatureSigners).where(and(
      eq(signatureSigners.requestId, requestId), eq(signatureSigners.userId, ids.one),
    )));
    expect(signer.status).toBe("declined");
    expect(signer.declineReason).toContain("cláusula 4");
    const [request] = await withTenant(orgId, (tx) => tx.select().from(signatureRequests).where(eq(signatureRequests.id, requestId)));
    expect(request.status).toBe("declined");
  });

  test("quem criou cancela um pedido aberto", async () => {
    const requestId = (await newRequest([ids.one])).json.data.id;
    const notMine = await call(`/signatures/${requestId}/cancel`, { method: "POST", token: tokens.two });
    expect(notMine.status).toBe(403);
    const ok = await call(`/signatures/${requestId}/cancel`, { method: "POST", token: tokens.owner });
    expect(ok.status).toBe(200);
    expect(ok.json.data.status).toBe("cancelled");
  });

  test("o prazo passado impede a assinatura e o job marca o pedido como expirado", async () => {
    const requestId = (await newRequest([ids.one])).json.data.id;
    await withTenant(orgId, (tx) => tx.update(signatureRequests)
      .set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(signatureRequests.id, requestId)));

    const r = await call(`/signatures/${requestId}/sign`, {
      method: "POST", token: tokens.one, json: { kind: "typed", signatureData: "Pessoa ONE", consent: true },
    });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe("EXPIRED");

    expect(await expireSignatureRequests(new Date(), orgId)).toBeGreaterThanOrEqual(1);
    const [request] = await withTenant(orgId, (tx) => tx.select().from(signatureRequests).where(eq(signatureRequests.id, requestId)));
    expect(request.status).toBe("expired");
    expect(signatureExpired(request.expiresAt)).toBe(true);
  });

  test("os pedidos à minha espera desaparecem depois de assinar", async () => {
    const requestId = (await newRequest([ids.two])).json.data.id;
    const before = await call("/signatures/pending", { token: tokens.two });
    expect(before.json.data.some((p: any) => p.requestId === requestId)).toBe(true);

    await call(`/signatures/${requestId}/sign`, {
      method: "POST", token: tokens.two, json: { kind: "typed", signatureData: "Pessoa TWO", consent: true },
    });
    const after = await call("/signatures/pending", { token: tokens.two });
    expect(after.json.data.some((p: any) => p.requestId === requestId)).toBe(false);
  });
});
