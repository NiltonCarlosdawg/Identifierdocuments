import { requireFeature } from "../middleware/plan";
import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { requireAuth } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { withTenant } from "../db/withTenant";
import { logger } from "../lib/logger";
import {
  confirmPhone, handleWebhook, phoneStatus, removePhone, startPhoneVerification, verifySignature, whatsappConfig, type PhoneError,
} from "../services/whatsapp.service";
import { handleInboundDocuments, listInboundDocuments, setInboundCategory } from "../services/whatsapp-inbound.service";

const MESSAGES: Record<PhoneError, string> = {
  DISABLED: "Os avisos por WhatsApp ainda não estão disponíveis.",
  INVALID_PHONE: "Número inválido. Use um telemóvel, por exemplo 923 456 789 ou +351 912 345 678.",
  CONSENT_REQUIRED: "É preciso aceitar receber avisos por WhatsApp.",
  NO_CODE: "Peça primeiro um código.",
  CODE_EXPIRED: "O código expirou. Peça outro.",
  CODE_INVALID: "Código errado.",
  TOO_MANY_ATTEMPTS: "Demasiadas tentativas. Peça outro código.",
};
const fail = (set: any, e: PhoneError) => { set.status = e === "DISABLED" ? 409 : 422; return { error: { code: e, message: MESSAGES[e] } }; };

/** O meu número de WhatsApp (perfil): consentimento, código de confirmação, desligar. */
export const whatsappMeModule = new (Elysia as any)({ prefix: "/me/whatsapp" })
  .use(requireAuth())
  .get("/", async ({ auth, tenantId }) => ({ data: await withTenant(tenantId, (tx) => phoneStatus(tx, auth!)) }),
    { detail: { summary: "Estado do WhatsApp do utilizador", tags: ["WhatsApp"] } })
  // Desligar fica sempre disponível, mesmo depois de o plano deixar de incluir o WhatsApp.
  .delete("/", async ({ auth, tenantId }) => {
    await withTenant(tenantId, (tx) => removePhone(tx, auth!));
    return { data: await withTenant(tenantId, (tx) => phoneStatus(tx, auth!)) };
  }, { detail: { summary: "Deixar de receber avisos por WhatsApp", tags: ["WhatsApp"] } })
  // Registar um número novo só com o WhatsApp no plano.
  .use(requireFeature("whatsapp"))
  .post("/", async ({ auth, body, set, tenantId }) => {
    if (!(await checkRateLimit(`wa-code:${auth!.userId}`, 3, 10 * 60_000))) {
      set.status = 429; return { error: { code: "RATE_LIMITED", message: "Já pediu vários códigos. Tente daqui a 10 minutos." } };
    }
    const r = await withTenant(tenantId, (tx) => startPhoneVerification(tx, auth!, body.phone, body.consent));
    return "error" in r ? fail(set, r.error) : { data: await withTenant(tenantId, (tx) => phoneStatus(tx, auth!)) };
  }, {
    body: t.Object({ phone: t.String({ maxLength: 30 }), consent: t.Boolean() }),
    detail: { summary: "Registar o número e enviar o código", tags: ["WhatsApp"] },
  })
  .post("/verify", async ({ auth, body, set, tenantId }) => {
    const r = await withTenant(tenantId, (tx) => confirmPhone(tx, auth!, body.code));
    return "error" in r ? fail(set, r.error) : { data: await withTenant(tenantId, (tx) => phoneStatus(tx, auth!)) };
  }, {
    body: t.Object({ code: t.String({ minLength: 6, maxLength: 6 }) }),
    detail: { summary: "Confirmar o número com o código", tags: ["WhatsApp"] },
  })

  // Documentos recebidos por WhatsApp (0056): lista e categoria de destino.
  .get("/inbound", async ({ tenantId }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listInboundDocuments(tx, tenantId) })),
    { detail: { summary: "Documentos recebidos por WhatsApp", tags: ["WhatsApp"] } })

  .put("/inbound-category", async ({ tenantId, auth, body, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => setInboundCategory(tx, auth!, tenantId, body.categoryId ?? null, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    body: t.Object({ categoryId: t.Union([t.String(), t.Null()]) }),
    detail: { summary: "Categoria dos documentos recebidos por WhatsApp", tags: ["WhatsApp"] },
  });

/**
 * Webhook da Meta (público): GET para a verificação inicial, POST com os estados das mensagens
 * e as respostas. Assinatura X-Hub-Signature-256 obrigatória.
 */
export const whatsappWebhookModule = new (Elysia as any)({ prefix: "/webhooks/whatsapp" })
  .get("/", ({ query, set }) => {
    const c = whatsappConfig();
    if (query["hub.mode"] === "subscribe" && c.verifyToken && query["hub.verify_token"] === c.verifyToken) return String(query["hub.challenge"] ?? "");
    set.status = 403; return "forbidden";
  })
  .post("/", async ({ request, set }) => {
    const c = whatsappConfig();
    const raw = await request.text();
    if (!verifySignature(raw, request.headers.get("x-hub-signature-256"), c.appSecret)) { set.status = 401; return "invalid signature"; }
    try {
      const payload = JSON.parse(raw);
      const r = await handleWebhook(payload);
      if (r.optOuts) logger.info({ optOuts: r.optOuts }, "[WHATSAPP] consentimento retirado por resposta");
      // Documentos (0056): descarrega e arquiva; falhas ficam registadas em whatsapp_inbound_documents.
      const archived = await handleInboundDocuments(payload);
      if (archived) logger.info({ archived }, "[WHATSAPP] documentos recebidos e arquivados");
    } catch (err) {
      // A Meta repete o envio se não responder 200: regista e responde na mesma.
      logger.warn({ err }, "[WHATSAPP] webhook com conteúdo inesperado");
    }
    return "ok";
  }, { parse: "none" });
