import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { approveOrder, OrderError } from "../services/order.service";
import { logger } from "../lib/logger";
import { getClientIp } from "../lib/ip";
import { checkRateLimit } from "../middleware/rateLimit";

/**
 * Webhook de confirmação de pagamento (Multicaixa / fornecedor de pagamentos).
 * O fornecedor faz um POST com o segredo partilhado; o DocID aprova o pedido
 * automaticamente e emite a licença. Sem o segredo configurado, o endpoint
 * responde 503 (pagamento continua manual pelo painel da provedora).
 */
export const paymentsModule = new (Elysia as any)({ prefix: "/payments" })

  .post("/webhook", async ({ body, request, set }: any) => {
    const ip = getClientIp(request);
    if (!(await checkRateLimit(`payments-webhook:${ip}`, 60, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Muitas tentativas." } };
    }

    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret) {
      set.status = 503;
      return { error: { code: "NOT_CONFIGURED", message: "Pagamento automático não configurado." } };
    }
    const provided = request.headers.get("x-payment-secret") || request.headers.get("x-webhook-secret") || "";
    if (provided !== secret) {
      set.status = 401;
      return { error: { code: "INVALID_SECRET", message: "Segredo inválido." } };
    }

    const systemProviderId = process.env.PAYMENT_SYSTEM_PROVIDER_ID;
    if (!systemProviderId) {
      set.status = 503;
      return { error: { code: "NOT_CONFIGURED", message: "Falta o utilizador de sistema para aprovar pedidos." } };
    }

    try {
      const result = await approveOrder(body.orderId, systemProviderId, ip);
      logger.info({ orderId: body.orderId }, "[PAYMENTS] Pedido aprovado automaticamente.");
      return result;
    } catch (err) {
      if (err instanceof OrderError) {
        set.status = err.status;
        return { error: { code: err.code, message: err.message } };
      }
      logger.error({ err, orderId: body.orderId }, "[PAYMENTS] Falha ao aprovar pedido.");
      set.status = 500;
      return { error: { code: "PAYMENT_ERROR", message: "Não foi possível aprovar o pedido." } };
    }
  }, {
    body: t.Object({
      orderId: t.String({ minLength: 1 }),
      reference: t.Optional(t.String()),
    }),
    detail: { summary: "Webhook de confirmação de pagamento (público, com segredo)", tags: ["Pagamentos"] },
  });
