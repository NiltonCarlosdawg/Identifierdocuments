import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { requireAuth } from "../middleware/auth";
import { withTenant } from "../db/withTenant";
import { safeError } from "../lib/errors";
import {
  cancelSignatureRequest, createSignatureRequest, declineSignature, getSignature,
  listDocumentSignatures, pendingSignatureRequests, signSignature, signatureCertificate,
} from "../services/signature.service";

/**
 * Assinatura electrónica (0053, docs/ASSINATURA_ELECTRONICA.md).
 * Um pedido pertence a um documento; cada assinante assina na sua vez.
 */
export const signaturesModule = new (Elysia as any)()
  .use(requireAuth())

  /** Pedidos à espera da assinatura desta pessoa. */
  .get("/signatures/pending", async ({ tenantId, auth }: any) => {
    return withTenant(tenantId, async (tx) => ({ data: await pendingSignatureRequests(tx, auth!, tenantId) }));
  }, { detail: { summary: "Pedidos de assinatura à minha espera", tags: ["Assinaturas"] } })

  /** Criar um pedido de assinatura para um documento. */
  .post("/documents/:param/signatures", async ({ tenantId, auth, params, body, set, clientIp }: any) => {
    try {
      const result = await withTenant(tenantId, (tx) =>
        createSignatureRequest(tx, auth!, tenantId, params.param, body, clientIp));
      if ("error" in result) { set.status = result.httpStatus; return { error: result.error }; }
      return { data: result };
    } catch (err) {
      set.status = 400;
      return { error: { code: "SIGNATURE_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ param: t.String() }),
    body: t.Object({
      title: t.String({ minLength: 1, maxLength: 200 }),
      message: t.Optional(t.String({ maxLength: 1000 })),
      signerUserIds: t.Array(t.String(), { minItems: 1, maxItems: 10 }),
      expiresInDays: t.Optional(t.Integer({ minimum: 1, maximum: 90 })),
    }),
    detail: { summary: "Pedir assinatura de um documento", tags: ["Assinaturas"] },
  })

  /** Pedidos de assinatura de um documento. */
  .get("/documents/:param/signatures", async ({ tenantId, auth, params, set }: any) => {
    const result = await withTenant(tenantId, (tx) => listDocumentSignatures(tx, auth!, tenantId, params.param));
    if (!Array.isArray(result)) { set.status = (result as any).httpStatus; return { error: (result as any).error }; }
    return { data: result };
  }, {
    params: t.Object({ param: t.String() }),
    detail: { summary: "Pedidos de assinatura do documento", tags: ["Assinaturas"] },
  })

  /** Um pedido com assinantes e documento. */
  .get("/signatures/:id", async ({ tenantId, auth, params, set }: any) => {
    const result = await withTenant(tenantId, (tx) => getSignature(tx, auth!, tenantId, params.id));
    if ("error" in result) { set.status = (result as any).httpStatus; return { error: result.error }; }
    return { data: result };
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Detalhe de um pedido de assinatura", tags: ["Assinaturas"] },
  })

  /** Assinar (nome escrito ou desenho). */
  .post("/signatures/:id/sign", async ({ tenantId, auth, params, body, set, clientIp, request }: any) => {
    try {
      const result = await withTenant(tenantId, (tx) =>
        signSignature(tx, auth!, tenantId, params.id, body, clientIp, request?.headers?.get?.("user-agent") ?? null));
      if ("error" in result) { set.status = (result as any).httpStatus; return { error: result.error }; }
      return { data: result };
    } catch (err) {
      set.status = 400;
      return { error: { code: "SIGNATURE_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({
      kind: t.Union([t.Literal("typed"), t.Literal("drawn")]),
      signatureData: t.String({ minLength: 1, maxLength: 200_000 }),
      consent: t.Boolean(),
    }),
    detail: { summary: "Assinar um pedido", tags: ["Assinaturas"] },
  })

  /** Recusar a assinatura, com motivo. */
  .post("/signatures/:id/decline", async ({ tenantId, auth, params, body, set, clientIp }: any) => {
    const result = await withTenant(tenantId, (tx) =>
      declineSignature(tx, auth!, tenantId, params.id, body.reason, clientIp));
    if ("error" in result) { set.status = (result as any).httpStatus; return { error: result.error }; }
    return { data: result };
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({ reason: t.Optional(t.String({ maxLength: 500 })) }),
    detail: { summary: "Recusar um pedido de assinatura", tags: ["Assinaturas"] },
  })

  /** Cancelar um pedido aberto (quem o criou ou um administrador). */
  .post("/signatures/:id/cancel", async ({ tenantId, auth, params, set, clientIp }: any) => {
    const result = await withTenant(tenantId, (tx) =>
      cancelSignatureRequest(tx, auth!, tenantId, params.id, clientIp));
    if ("error" in result) { set.status = (result as any).httpStatus; return { error: result.error }; }
    return { data: result };
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Cancelar um pedido de assinatura", tags: ["Assinaturas"] },
  })

  /** Certificado de conclusão em PDF. */
  .get("/signatures/:id/certificate", async ({ tenantId, auth, params, set }: any) => {
    const result = await withTenant(tenantId, (tx) => signatureCertificate(tx, auth!, tenantId, params.id));
    if ("error" in result) { set.status = (result as any).httpStatus; return { error: result.error }; }
    set.headers["Content-Type"] = "application/pdf";
    set.headers["Content-Disposition"] = `attachment; filename="${result.filename}"`;
    return result.pdf;
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Certificado de assinatura (PDF)", tags: ["Assinaturas"] },
  });
