import Elysia from "elysia";
import { suggestIdentifierFields } from "../services/ai-fields.service";
import { identifierText, suggestFieldsFromText, updateIdentifierFields } from "../services/identifier-fields.service";
import { Type as t } from "@sinclair/typebox";
import { db } from "../db";
import { generateIdentifier, listIdentifiers, getIdentifier, cancelIdentifier, exportIdentifiersCsv } from "../services/identifier.service";
import { leaseIdentifiers, releaseLease, forceReleaseLease, registerOfflineIdentifiers, assertDeviceUsable } from "../services/lease.service";
import { requireAuth, getFreshRoles } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { withTenant } from "../db/withTenant";
import { onIdentifierCancelled } from "../services/email/tenant-email.service";
import { eq, and } from "drizzle-orm";
import { auditLogs, categories, devices } from "../db/schema";
import { safeError } from "../lib/errors";
import { getClientIp } from "../lib/ip";
import { isTenantAdmin } from "../services/access-decision.service";
import { checkIdentifierQuota, SubscriptionError } from "../services/subscription.service";
import { getOrIssueQr, QrError, revokeIdentifier, supersedeIdentifier } from "../services/qr-issue.service";

export const identifiersModule = new (Elysia as any)({ prefix: "/identifiers" })
  .use(requireAuth())

  .post("/lease", async ({ auth, body, set, request, tenantId }) => {
    try {
      return await withTenant(tenantId, async (tx) => {
        try {
          const ip = getClientIp(request);
          const targetSectorId = body.sectorId ?? auth!.sectorId;
          const result = await leaseIdentifiers(tx, auth!, {
            deviceId: body.deviceId, categoryId: body.categoryId,
            sectorId: targetSectorId ?? undefined,
          }, ip);
          return { data: result };
        } catch (err: any) {
          console.error("[LEASE_ERROR]", err);
          throw err;
        }
      });
    } catch (err: any) {
      if (err instanceof SubscriptionError) {
        set.status = 403;
        return { error: { code: err.code, message: err.message } };
      }
      set.status = 400;
      return { error: { code: "LEASE_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      deviceId: t.String(),
      categoryId: t.String(),
      sectorId: t.Optional(t.String()),
    }),
    detail: { summary: "Reservar lote de sequências (lease)", tags: ["Identificadores"] },
  })

  .post("/release", async ({ auth, body, set, request, tenantId }) => {
    try {
      return await withTenant(tenantId, async (tx) => {
        try {
          const ip = getClientIp(request);
          const result = await releaseLease(tx, auth!, { leaseId: body.leaseId }, ip);
          return { data: result };
        } catch (err: any) {
          console.error("[RELEASE_ERROR]", err);
          throw err;
        }
      });
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "RELEASE_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({ leaseId: t.String() }),
    detail: { summary: "Libertar lease (devolver não-usados ao pool)", tags: ["Identificadores"] },
  })

  .post("/force-release", async ({ auth, body, set, request, tenantId }) => {
    const freshRoles = await getFreshRoles(auth!.userId, auth!.tenantId);
    if (!freshRoles.includes("ORG_ADMIN")) {
      set.status = 403;
      return { error: { code: "FORBIDDEN", message: "Apenas administradores podem forçar libertação." } };
    }
    try {
      return await withTenant(tenantId, async (tx) => {
        try {
          const ip = getClientIp(request);
          const result = await forceReleaseLease(tx, auth!, { leaseId: body.leaseId }, ip);
          return { data: result };
        } catch (err: any) {
          console.error("[FORCE_RELEASE_ERROR]", err);
          throw err;
        }
      });
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "FORCE_RELEASE_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({ leaseId: t.String() }),
    detail: { summary: "Forçar libertação de lease (admin)", tags: ["Identificadores"] },
  })

  .post("/register-offline", async ({ auth, body, set, clientIp, tenantId }) => {
    try {
      return await withTenant(tenantId, async (tx) => {
        try {
            const result = await registerOfflineIdentifiers(tx, auth!, {
            deviceId: body.deviceId,
            leaseId: body.leaseId,
            identifiers: body.identifiers,
            idempotencyKey: body.idempotencyKey,
          }, clientIp);
          return { data: result };
        } catch (err: any) {
          console.error("[REGISTER_OFFLINE_ERROR]", err);
          throw err;
        }
      });
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "REGISTER_OFFLINE_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      deviceId: t.String(),
      leaseId: t.String(),
      identifiers: t.Array(t.Object({
        sequence: t.Integer(),
        identifier: t.Optional(t.String({ maxLength: 120 })),
        issuedTo: t.Optional(t.String()),
        description: t.Optional(t.String()),
        visibility: t.Optional(t.Union([t.Literal("public"), t.Literal("sector_only")])),
        origin: t.Optional(t.Union([t.Literal("digital"), t.Literal("physical")])),
      })),
      idempotencyKey: t.Optional(t.String()),
    }),
    detail: { summary: "Registar identificadores gerados offline", tags: ["Identificadores"] },
  })

  .post("/register-offline-loose", async ({ auth, body, set, request, tenantId }) => {
    try {
      return await withTenant(tenantId, async (tx) => {
        try {
          const ip = getClientIp(request);

          const device = await tx.query.devices.findFirst({
            where: and(eq(devices.id, body.deviceId), eq(devices.tenantId, tenantId)),
          });
          if (!device) { set.status = 404; return { error: { code: "NOT_FOUND", message: "Dispositivo não encontrado." } }; }
          await assertDeviceUsable(tx, auth!, device as any);

          const cat = await tx.query.categories.findFirst({ where: eq(categories.id, body.categoryId) });
          if (!cat) { set.status = 404; return { error: { code: "NOT_FOUND", message: "Categoria não encontrada." } }; }
          if (cat.requiresSequential) { set.status = 400; return { error: { code: "CATEGORY_SEQUENTIAL", message: "Categoria requer sequenciação. Use /identifiers/register-offline em vez de -loose." } }; }

          // Mesmo teto mensal que /generate (antes este caminho não tinha nenhum). O estado
          // expirado/suspenso não bloqueia aqui: a fila offline criada antes da expiração
          // tem de continuar a sincronizar (ver docs/LICENCAS.md), por isso só o teto conta.
          const limit = await checkIdentifierQuota(tenantId, tx, true);
          if (limit) { set.status = 403; return { error: limit }; }

            const result = await generateIdentifier(tx, auth!, ({
            categoryId: body.categoryId,
            issuedTo: body.issuedTo,
            description: body.description,
            origin: body.origin ?? "physical",
            visibility: body.visibility,
            sectorId: body.sectorId ?? auth!.sectorId ?? undefined,
            idempotencyKey: body.idempotencyKey,
          } as any), ip);

          return { data: result };
        } catch (err: any) {
          console.error("[REGISTER_OFFLINE_LOOSE_ERROR]", err);
          throw err;
        }
      });
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "REGISTER_OFFLINE_LOOSE_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      deviceId: t.String(),
      categoryId: t.String(),
      issuedTo: t.Optional(t.String()),
      description: t.Optional(t.String()),
      visibility: t.Optional(t.Union([t.Literal("public"), t.Literal("sector_only")])),
      origin: t.Optional(t.Union([t.Literal("digital"), t.Literal("physical")])),
      sectorId: t.Optional(t.String()),
      idempotencyKey: t.Optional(t.String()),
    }),
    detail: { summary: "Registar identificador offline (categoria não-sequencial)", tags: ["Identificadores"] },
  })

  .post("/generate", async ({ auth, body, set, request, tenantId }) => {
    try {
      return await withTenant(tenantId, async (tx) => {
        try {
          const ip = getClientIp(request); // client IP parsed and validated by getClientIp
          if (!(await checkRateLimit(`generate:${ip}:${auth!.userId}`, 20, 60_000))) {
            set.status = 429;
            return { error: { code: "RATE_LIMITED", message: "Muitos pedidos. Tente novamente em 1 minuto." } };
          }
          const targetSectorId = body.sectorId ?? auth!.sectorId;
          if (!targetSectorId) {
            set.status = 422; return { error: { code: "VALIDATION_ERROR", message: "Sector não definido." } };
          }
          const isAdmin = isTenantAdmin(await getFreshRoles(auth!.userId, auth!.tenantId));
          if (targetSectorId !== auth!.sectorId && !isAdmin) {
            set.status = 403; return { error: { code: "FORBIDDEN", message: "Não pode gerar identificadores para outro sector." } };
          }
          const limit = await checkIdentifierQuota(tenantId, tx, isAdmin, auth!.userId);
          if (limit) { set.status = 403; return { error: limit }; }
          const result = await generateIdentifier(tx, auth!, {
            categoryId: body.categoryId, issuedTo: body.issuedTo,
            description: body.description, origin: body.origin,
            visibility: body.visibility, sectorId: targetSectorId,
          });
          return { data: result };
        } catch (err: any) {
          console.error("[GENERATE_ERROR]", err);
          throw err;
        }
      });
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "IDENTIFIER_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      categoryId: t.String(),
      issuedTo: t.Optional(t.String()),
      description: t.Optional(t.String()),
      origin: t.Optional(t.Union([t.Literal("digital"), t.Literal("physical")])),
      visibility: t.Optional(t.Union([t.Literal("public"), t.Literal("sector_only")])),
      sectorId: t.Optional(t.String()),
    }),
    detail: { summary: "Gerar identificador", tags: ["Identificadores"] },
  })

  .get("/", async ({ auth, query, set, tenantId }) => {
    try {
      return await withTenant(tenantId, async (tx) => {
        return listIdentifiers(tx, auth!, {
          categoryId: query.categoryId, status: query.status,
          origin: query.origin, q: query.q,
          page: query.page ? (Number.isFinite(parseInt(query.page, 10)) ? Math.max(1, parseInt(query.page, 10)) : 1) : 1,
          limit: query.limit ? (Number.isFinite(parseInt(query.limit, 10)) ? Math.min(Math.max(1, parseInt(query.limit, 10)), 100) : 20) : 20,
        });
      });
    } catch (err: any) {
      set.status = 500;
      return { error: { code: "INTERNAL_ERROR", message: safeError(err) } };
    }
  }, {
    query: t.Object({
      categoryId: t.Optional(t.String()), status: t.Optional(t.String()),
      origin: t.Optional(t.String()), page: t.Optional(t.String()),
      limit: t.Optional(t.String()),
      // Pesquisa no identificador, destinatário, descrição, outra parte e NIF.
      q: t.Optional(t.String({ maxLength: 100 })),
    }),
    detail: { summary: "Listar identificadores", tags: ["Identificadores"] },
  })

  // Exportação CSV com os mesmos filtros e pesquisa da lista (antes de "/:identifier").
  .get("/export", async ({ auth, query, set, tenantId, request }) => {
    if (!(await checkRateLimit(`identifiers:export:${auth!.userId}`, 10, 3_600_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Limite de exportações atingido. Tente novamente dentro de 1 hora." } };
    }
    try {
      const { csv, rows, truncated } = await withTenant(tenantId, async (tx) => {
        const r = await exportIdentifiersCsv(tx, auth!, { categoryId: query.categoryId, status: query.status, origin: query.origin, q: query.q });
        await tx.insert(auditLogs).values({
          tenantId, userId: auth!.userId, action: "IDENTIFIERS_EXPORTED", resource: "identifiers",
          metadata: JSON.stringify({ rows: r.rows, truncated: r.truncated, filters: { q: query.q ?? null, status: query.status ?? null, origin: query.origin ?? null } }),
          ip: getClientIp(request),
        });
        return r;
      });
      set.headers["Content-Type"] = "text/csv; charset=utf-8";
      set.headers["Content-Disposition"] = `attachment; filename="identificadores-${new Date().toISOString().slice(0, 10)}.csv"`;
      set.headers["X-Rows"] = String(rows);
      if (truncated) set.headers["X-Truncated"] = "true";
      return csv;
    } catch (err: any) {
      set.status = 500;
      return { error: { code: "INTERNAL_ERROR", message: safeError(err) } };
    }
  }, {
    query: t.Object({
      categoryId: t.Optional(t.String()), status: t.Optional(t.String()), origin: t.Optional(t.String()),
      q: t.Optional(t.String({ maxLength: 100 })),
    }),
    detail: { summary: "Exportar identificadores (CSV)", tags: ["Identificadores"] },
  })

  .get("/:identifier", async ({ auth, params, set, tenantId }) => {
    return withTenant(tenantId, async (tx) => {
      const result = await getIdentifier(tx, auth!, params.identifier);
      if (!result) { set.status = 404; return { error: { code: "NOT_FOUND", message: "Identificador não encontrado." } }; }
      return { data: result };
    });
  }, {
    params: t.Object({ identifier: t.String() }),
    detail: { summary: "Consultar identificador", tags: ["Identificadores"] },
  })

  // QR de autenticidade: devolve o QR do identificador, emitindo-o na primeira vez.
  .post("/:identifier/qr", async ({ auth, params, set, clientIp, tenantId }) => {
    try {
      return { data: await withTenant(tenantId, (tx) => getOrIssueQr(tx, auth!, params.identifier, { ip: clientIp })) };
    } catch (err: any) {
      if (err instanceof QrError) { set.status = err.status; return { error: { code: err.code, message: err.message } }; }
      set.status = 400;
      return { error: { code: "QR_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ identifier: t.String() }),
    detail: { summary: "QR de autenticidade do identificador (emite na primeira vez)", tags: ["Identificadores"] },
  })

  // Reemitir (ex.: chave comprometida): o QR anterior continua válido, porque pode já estar impresso.
  .post("/:identifier/qr/reissue", async ({ auth, params, set, clientIp, tenantId }) => {
    if (!isTenantAdmin(await getFreshRoles(auth!.userId, auth!.tenantId))) {
      set.status = 403; return { error: { code: "FORBIDDEN", message: "Só o administrador pode reemitir o QR." } };
    }
    try {
      return { data: await withTenant(tenantId, (tx) => getOrIssueQr(tx, auth!, params.identifier, { ip: clientIp, reissue: true })) };
    } catch (err: any) {
      if (err instanceof QrError) { set.status = err.status; return { error: { code: err.code, message: err.message } }; }
      set.status = 400;
      return { error: { code: "QR_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ identifier: t.String() }),
    detail: { summary: "Reemitir o QR de autenticidade (administrador)", tags: ["Identificadores"] },
  })

  // Revogar (semana 3): quem ler o QR passa a ver "revogado". Só o administrador; irreversível.
  .post("/:identifier/revoke", async ({ auth, params, body, set, clientIp, tenantId }) => {
    if (!isTenantAdmin(await getFreshRoles(auth!.userId, auth!.tenantId))) {
      set.status = 403; return { error: { code: "FORBIDDEN", message: "Só o administrador pode revogar." } };
    }
    try {
      return { data: await withTenant(tenantId, (tx) => revokeIdentifier(tx, auth!, params.identifier, body, clientIp)) };
    } catch (err: any) {
      if (err instanceof QrError) { set.status = err.status; return { error: { code: err.code, message: err.message } }; }
      set.status = 400; return { error: { code: "REVOKE_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ identifier: t.String() }),
    body: t.Object({ reason: t.String({ maxLength: 500 }), reasonPublic: t.Optional(t.Boolean()) }),
    detail: { summary: "Revogar um documento (QR passa a mostrar revogado)", tags: ["Identificadores"] },
  })

  // Indicar o documento que substitui este (by = null tira a indicação). Só o administrador.
  .post("/:identifier/supersede", async ({ auth, params, body, set, clientIp, tenantId }) => {
    if (!isTenantAdmin(await getFreshRoles(auth!.userId, auth!.tenantId))) {
      set.status = 403; return { error: { code: "FORBIDDEN", message: "Só o administrador pode indicar a substituição." } };
    }
    try {
      return { data: await withTenant(tenantId, (tx) => supersedeIdentifier(tx, auth!, params.identifier, body.by, clientIp)) };
    } catch (err: any) {
      if (err instanceof QrError) { set.status = err.status; return { error: { code: err.code, message: err.message } }; }
      set.status = 400; return { error: { code: "SUPERSEDE_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ identifier: t.String() }),
    body: t.Object({ by: t.Union([t.String({ maxLength: 64 }), t.Null()]) }),
    detail: { summary: "Indicar o documento que substitui este", tags: ["Identificadores"] },
  })

  // Campos do documento (outra parte, NIF, valor, validade): quem pode escrever no identificador.
  .patch("/:identifier/fields", async ({ auth, params, body, set, clientIp, tenantId }) => {
    const r = await withTenant(tenantId, (tx) => updateIdentifierFields(tx, auth!, params.identifier, body, clientIp));
    if ("error" in r) {
      const status = { NOT_FOUND: 404, FORBIDDEN: 403, CANCELLED: 409 } as Record<string, number>;
      const message: Record<string, string> = {
        NOT_FOUND: "Identificador não encontrado.", FORBIDDEN: "Sem permissão para editar este documento.",
        CANCELLED: "O identificador está anulado.", INVALID_NIF: "NIF inválido: 10 algarismos (empresa) ou o número do BI.",
        INVALID_AMOUNT: "Valor inválido.", INVALID_CURRENCY: "Moeda inválida.", INVALID_DATE: "Data de validade inválida.",
        INVALID_COUNTERPARTY: "Nome demasiado longo (máximo 200 caracteres).",
      };
      set.status = status[r.error] ?? 400;
      return { error: { code: r.error, message: message[r.error] } };
    }
    return { data: r.data };
  }, {
    params: t.Object({ identifier: t.String() }),
    body: t.Object({
      counterparty: t.Optional(t.Union([t.String({ maxLength: 300 }), t.Null()])),
      counterpartyNif: t.Optional(t.Union([t.String({ maxLength: 40 }), t.Null()])),
      amount: t.Optional(t.Union([t.Number(), t.String({ maxLength: 40 }), t.Null()])),
      currency: t.Optional(t.Union([t.String({ maxLength: 3 }), t.Null()])),
      validUntil: t.Optional(t.Union([t.String({ maxLength: 10 }), t.Null()])),
    }),
    detail: { summary: "Editar os campos do documento", tags: ["Identificadores"] },
  })

  // Sugestões para os campos (regras e, se a organização permitir, IA). Não grava nada.
  .post("/:identifier/fields/suggest", async ({ auth, params, set, clientIp, tenantId }) => {
    if (!(await checkRateLimit(`ai-fields:${auth!.userId}`, 20, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiados pedidos. Tente daqui a um minuto." } };
    }
    const r = await withTenant(tenantId, (tx) => suggestIdentifierFields(tx, auth!, params.identifier, clientIp));
    if ("error" in r) {
      set.status = r.error === "NOT_FOUND" ? 404 : 403;
      return { error: { code: r.error, message: r.error === "NOT_FOUND" ? "Identificador não encontrado." : "Sem permissão para editar este documento." } };
    }
    return { data: r.data };
  }, {
    params: t.Object({ identifier: t.String() }),
    detail: { summary: "Sugerir os campos do documento a partir do texto", tags: ["Identificadores"] },
  })

  // Campos lidos do texto com confiança, sem IA e sem gravar (P1 nº 10).
  .get("/:identifier/fields/suggestions", async ({ auth, params, set, tenantId }) => {
    const r = await withTenant(tenantId, (tx) => identifierText(tx, auth!, params.identifier));
    if (!r) { set.status = 404; return { error: { code: "NOT_FOUND", message: "Identificador ou documento não encontrado." } }; }
    if ("error" in r) { set.status = 403; return { error: { code: "FORBIDDEN", message: "Sem acesso a este documento." } }; }
    return { data: { fields: suggestFieldsFromText(r.text), textSource: r.textSource } };
  }, {
    params: t.Object({ identifier: t.String() }),
    detail: { summary: "Campos sugeridos a partir do texto, com confiança", tags: ["Identificadores"] },
  })

  .patch("/:identifier/cancel", async ({ auth, params, body, set, clientIp, tenantId }) => {
    try {
      return await withTenant(tenantId, async (tx) => {
        try {
          const result = await cancelIdentifier(tx, auth!, params.identifier, body.reason, clientIp);
          await onIdentifierCancelled(tx, { tenantId, identifier: params.identifier, userId: auth!.userId, reason: body.reason });
          return { data: result };
        } catch (err: any) {
          console.error("[CANCEL_ERROR]", err);
          throw err;
        }
      });
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "CANCEL_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ identifier: t.String() }),
    body: t.Object({ reason: t.String() }),
    detail: { summary: "Cancelar identificador", tags: ["Identificadores"] },
  });
