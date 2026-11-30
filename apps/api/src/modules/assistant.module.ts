import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { requireAuth } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { withTenant } from "../db/withTenant";
import { safeError } from "../lib/errors";
import { ask } from "../services/assistant.service";

/** Assistente: perguntas sobre os documentos que a pessoa pode abrir (services/assistant.service.ts). */
export const assistantModule = new (Elysia as any)({ prefix: "/assistant" })
  .use(requireAuth())
  .post("/ask", async ({ auth, body, set, clientIp, tenantId }) => {
    if (!(await checkRateLimit(`assistant:${auth!.userId}`, 10, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiadas perguntas seguidas. Tente daqui a um minuto." } };
    }
    try {
      return { data: await withTenant(tenantId, (tx) => ask(tx, auth!, body.question, clientIp)) };
    } catch (err: any) {
      set.status = 500;
      return { error: { code: "ASSISTANT_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({ question: t.String({ minLength: 3, maxLength: 500 }) }),
    detail: { summary: "Perguntar ao assistente sobre os documentos", tags: ["Assistente"] },
  });
