import { requireFeature } from "../middleware/plan";
import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { requireAuth } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { withTenant } from "../db/withTenant";
import { safeError } from "../lib/errors";
import { ask, clearAssistantHistory, listAssistantHistory, summarizeDocument } from "../services/assistant.service";

/** Assistente: perguntas sobre os documentos que a pessoa pode abrir (services/assistant.service.ts). */
export const assistantModule = new (Elysia as any)({ prefix: "/assistant" })
  .use(requireAuth())
  .use(requireFeature("assistant"))
  .post("/ask", async ({ auth, body, set, clientIp, tenantId }) => {
    if (!(await checkRateLimit(`assistant:${auth!.userId}`, 10, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiadas perguntas seguidas. Tente daqui a um minuto." } };
    }
    try {
      return { data: await withTenant(tenantId, (tx) => ask(tx, auth!, body.question, clientIp, undefined, {
        history: body.history, contextDocumentIds: body.contextDocumentIds,
      })) };
    } catch (err: any) {
      set.status = 500;
      return { error: { code: "ASSISTANT_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      question: t.String({ minLength: 3, maxLength: 500 }),
      // Conversa (a app guarda a sessão; o servidor guarda o histórico por pessoa): até 3 voltas e os documentos já citados.
      history: t.Optional(t.Array(t.Object({ question: t.String({ maxLength: 500 }), answer: t.Optional(t.Union([t.String({ maxLength: 3000 }), t.Null()])) }), { maxItems: 3 })),
      contextDocumentIds: t.Optional(t.Array(t.String(), { maxItems: 20 })),
    }),
    detail: { summary: "Perguntar ao assistente sobre os documentos", tags: ["Assistente"] },
  })

  // Histórico da pessoa (0059): as suas últimas perguntas e respostas.
  .get("/history", async ({ auth, tenantId, query }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listAssistantHistory(tx, auth!, Number(query.limit ?? 20)) })),
    {
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { summary: "Histórico do assistente", tags: ["Assistente"] },
    })

  .delete("/history", async ({ auth, tenantId }: any) =>
    withTenant(tenantId, async (tx) => ({ data: { deleted: await clearAssistantHistory(tx, auth!) } })),
    { detail: { summary: "Apagar o histórico do assistente", tags: ["Assistente"] } })

  // Resumo de um documento pela IA (com a IA ligada na organização e acesso ao documento).
  .post("/summarize", async ({ auth, body, set, clientIp, tenantId }) => {
    if (!(await checkRateLimit(`assistant-summary:${auth!.userId}`, 10, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiados pedidos seguidos. Tente daqui a um minuto." } };
    }
    try {
      const r = await withTenant(tenantId, (tx) => summarizeDocument(tx, auth!, body.documentId, clientIp));
      if ("code" in r) { set.status = r.status; return { error: { code: r.code, message: r.message } }; }
      return { data: r };
    } catch (err: any) {
      set.status = 500;
      return { error: { code: "ASSISTANT_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({ documentId: t.String() }),
    detail: { summary: "Resumir um documento", tags: ["Assistente"] },
  });
