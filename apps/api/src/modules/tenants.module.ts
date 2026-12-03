import { hashPassword } from "../lib/password";
import { INDUSTRIES, INDUSTRY_IDS } from "../lib/industries";
import { setOrgIndustries, orgIndustries, categoryAvailable } from "../services/industry.service";
import { randomUUID } from "node:crypto";
import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { sql } from "drizzle-orm";
import { organizations, sectors, users, roles, userRoles, identifiers, auditLogs, categories, expiryRules } from "../db/schema";
import { eq, and, isNull, inArray } from "drizzle-orm";
import { requireAuth, requireRole } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { collectStats } from "./stats.module";
import { safeError } from "../lib/errors";
import { getClientIp } from "../lib/ip";
import { getFreePlan, getSubscriptionContext } from "../services/subscription.service";
import { getTenantLicense, legacyLicenseState, trialLicenseValues } from "../services/license.service";
import { defaultIdentifierPrefix, IDENTIFIER_PREFIX_MESSAGE, normalizeIdentifierPrefix } from "../lib/identifier-prefix";

export const tenantsModule = new (Elysia as any)({ prefix: "/tenants" })

  .post("/", async ({ body, set, request }) => {
    const allowPublic = process.env.ALLOW_PUBLIC_ONBOARDING === "true";
    const expectedKey = process.env.ONBOARDING_SECRET;
    const providedKey = request.headers.get("x-onboarding-secret");
    if (!allowPublic && (!expectedKey || providedKey !== expectedKey)) {
      set.status = 403;
      return { error: { code: "ONBOARDING_DISABLED", message: "A criação de organizações não está disponível. Contacte o administrador." } };
    }

    if (!body.termsAccepted) {
      set.status = 400;
      return { error: { code: "TERMS_NOT_ACCEPTED", message: "Deve aceitar os Termos e Condições para criar a organização." } };
    }

    const ip = getClientIp(request);
    if (!(await checkRateLimit(`onboarding:${ip}`, 3, 3600_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Muitas tentativas de registo. Tente novamente em 1 hora." } };
    }
    let identifierPrefix: string;
    if (body.identifierPrefix !== undefined && body.identifierPrefix !== "") {
      const normalized = normalizeIdentifierPrefix(body.identifierPrefix);
      if (!normalized) {
        set.status = 422;
        return { error: { code: "INVALID_IDENTIFIER_PREFIX", message: IDENTIFIER_PREFIX_MESSAGE } };
      }
      identifierPrefix = normalized;
    } else {
      identifierPrefix = "";
    }
    try {
      const slug = body.slug ?? body.name.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 63);

      const orgRows = (await db.execute(sql`SELECT * FROM auth_find_org_by_slug(${slug})`)) as unknown as Array<{ id: string }>;
      if (orgRows[0]) {
        set.status = 409;
        return { error: { code: "SLUG_TAKEN", message: "Este endereço já está em uso." } };
      }

      const orgId = randomUUID();
      const result = await withTenant(orgId, async (tx) => {
        const freePlan = await getFreePlan(tx);
        const [org] = await tx
          .insert(organizations)
          .values({
            id: orgId,
            name: body.name,
            slug,
            identifierPrefix: identifierPrefix || defaultIdentifierPrefix(slug),
            planId: freePlan.id,
            termsAccepted: true,
            termsAcceptedAt: new Date(),
            ...trialLicenseValues(),
          })
          .returning();

        const [sector] = await tx
          .insert(sectors)
          .values({ tenantId: org.id, name: "Administração", code: "ADM" })
          .returning();

        // Modelo de setor de atividade escolhido no registo: categorias e departamentos sugeridos.
        if (body.industry) await setOrgIndustries(tx, { tenantId: org.id, userId: null, industries: [body.industry], createSectors: true });

        const passwordHash = await hashPassword(body.adminPassword);

        const [adminUser] = await tx
          .insert(users)
          .values({
            tenantId: org.id,
            sectorId: sector.id,
            email: body.adminEmail,
            passwordHash,
            fullName: body.adminName ?? "Administrador",
            isActive: true,
          })
          .returning();

        const orgAdminRole = await tx.query.roles.findFirst({
          where: and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId)),
        });

        if (!orgAdminRole) {
          throw new Error("Não foi possível concluir a configuração inicial. Contacte o suporte.");
        }

        await tx.insert(userRoles).values({
          userId: adminUser.id,
          roleId: orgAdminRole.id,
          sectorId: sector.id,
          grantedBy: adminUser.id,
        });

        return { org, adminUser };
      });

      return {
        data: {
          id: result.org.id,
          name: result.org.name,
          slug: result.org.slug,
          identifierPrefix: result.org.identifierPrefix,
          admin: {
            id: result.adminUser.id,
            email: result.adminUser.email,
            fullName: result.adminUser.fullName,
          },
        },
      };
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "ONBOARDING_ERROR", message: err.message } };
    }
  }, {
    body: t.Object({
      name: t.String({ minLength: 2 }),
      slug: t.Optional(t.String({ minLength: 2, pattern: "^[a-z0-9-]+$" })),
      adminEmail: t.String({ format: "email" }),
      adminPassword: t.String({ minLength: 6 }),
      adminName: t.Optional(t.String()),
      identifierPrefix: t.Optional(t.String({ maxLength: 6 })),
      industry: t.Optional(t.Union(INDUSTRY_IDS.map(id => t.Literal(id)))),
      termsAccepted: t.Boolean(),
    }),
    detail: { summary: "Criar organização (onboarding público)", tags: ["Organizações"] },
  })

  // Público: o registo (onboarding) mostra os modelos antes de haver sessão.
  .get("/industries", () => ({
    data: INDUSTRY_IDS.map(id => ({ id, name: INDUSTRIES[id].name, sectors: INDUSTRIES[id].sectors })),
  }), { detail: { summary: "Modelos por setor disponíveis", tags: ["Organizações"] } })

  .use(requireAuth())

  .get("/me", async ({ auth, set }) => {
    const org = await withTenant(auth!.tenantId, (tx) => tx.query.organizations.findFirst({
      where: eq(organizations.id, auth!.tenantId),
    }));
    if (!org) {
      set.status = 404;
      return { error: { code: "NOT_FOUND", message: "Organização não encontrada." } };
    }
    const { plan, status } = await getSubscriptionContext(auth!.tenantId);
    const license = await getTenantLicense(auth!.tenantId);
    return {
      data: {
        ...org,
        license,
        subscription: {
          status,
          planName: plan.name,
          price: plan.price,
          isFree: plan.isFree,
          /** Funcionalidades do plano: a app esconde ou tranca o que não está incluído. */
          features: plan.features ?? [],
          limits: {
            maxUsers: org.licenseMaxUsers ?? plan.maxUsers,
            monthlyIdentifiers: plan.monthlyOnlineIdentifiers,
            monthlyIdentifiersPerUser: plan.monthlyIdentifiersPerUser,
          },
          expiresAt: org.licenseValidUntil?.toISOString() ?? null,
        },
      },
    };
  }, {
    detail: { summary: "Dados da organização", tags: ["Organizações"] },
  })

  // Formato antigo (desktop até 1.2.10); os dados são os mesmos de GET /tenants/me → license.
  .get("/me/license", async ({ auth }) => {
    const info = await getTenantLicense(auth!.tenantId);
    return {
      data: {
        licenseNumber: info?.licenseNumber || null,
        state: info ? legacyLicenseState(info) : "none",
        status: info ? (info.state === "suspended" ? "suspended" : info.isTrial ? "trial" : "active") : null,
        planName: info?.plan || null,
        maxUsers: info?.maxUsers ?? null,
        validUntil: info?.validUntil ?? null,
      },
    };
  }, { detail: { summary: "Licença da organização (formato antigo)", tags: ["Organizações"] } })

  .use(requireRole("ORG_ADMIN"))

  .get("/me/stats", async ({ auth, set }) => {
    try {
      const stats = await collectStats(auth!.tenantId);
      return { data: stats };
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "STATS_ERROR", message: safeError(err) } };
    }
  }, {
    detail: { summary: "Estatísticas da organização", tags: ["Organizações"] },
  })

  .patch("/me", async ({ auth, body, set }) => {
    try {
      const updates: Record<string, unknown> = {};
      if (body.name !== undefined) updates.name = body.name;
      if (body.aiDocumentText !== undefined) updates.aiDocumentText = body.aiDocumentText;
      if (body.identifierPrefix !== undefined) {
        const normalized = normalizeIdentifierPrefix(body.identifierPrefix);
        if (!normalized) {
          set.status = 422;
          return { error: { code: "INVALID_IDENTIFIER_PREFIX", message: IDENTIFIER_PREFIX_MESSAGE } };
        }
        updates.identifierPrefix = normalized;
      }

      if (Object.keys(updates).length === 0) {
        set.status = 400;
        return { error: { code: "UPDATE_ERROR", message: "Nada para actualizar." } };
      }
      // organizations tem RLS forçado: sem withTenant a actualização afectava 0 linhas
      // (e devolvia data: undefined) com um utilizador da BD sem BYPASSRLS.
      const result = await withTenant(auth!.tenantId, async (tx) => {
        if (updates.identifierPrefix !== undefined) {
          const [current] = await tx.select({ prefix: organizations.identifierPrefix })
            .from(organizations).where(eq(organizations.id, auth!.tenantId));
          if (current && current.prefix !== updates.identifierPrefix) {
            // Mudar o prefixo depois de emitir identificadores parte a série: os números
            // seguintes saíam com outro prefixo e os documentos antigos deixavam de bater.
            const [issued] = await tx.select({ id: identifiers.id }).from(identifiers)
              .where(eq(identifiers.tenantId, auth!.tenantId)).limit(1);
            if (issued) return { locked: true as const };
          }
        }
        const [org] = await tx
          .update(organizations)
          .set(updates)
          .where(eq(organizations.id, auth!.tenantId))
          .returning();
        if (updates.aiDocumentText !== undefined) {
          // Decisão de privacidade: fica registado quem a tomou.
          await tx.insert(auditLogs).values({
            tenantId: auth!.tenantId, userId: auth!.userId, action: "AI_DOCUMENT_TEXT", resource: "organizations",
            resourceId: auth!.tenantId, metadata: JSON.stringify({ enabled: updates.aiDocumentText }),
          });
        }
        return { org };
      });
      if ("locked" in result) {
        set.status = 409;
        return {
          error: {
            code: "PREFIX_LOCKED",
            message: "O prefixo não pode ser alterado depois de a organização emitir identificadores.",
          },
        };
      }
      const org = result.org;
      if (!org) {
        set.status = 404;
        return { error: { code: "NOT_FOUND", message: "Organização não encontrada." } };
      }
      return { data: org };
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "UPDATE_ERROR", message: err.message } };
    }
  }, {
    body: t.Object({
      name: t.Optional(t.String()),
      identifierPrefix: t.Optional(t.String({ maxLength: 6 })),
      aiDocumentText: t.Optional(t.Boolean()),
    }),
    detail: { summary: "Actualizar organização", tags: ["Organizações"] },
  })

  // Avisos de validade (0048): primeiro aviso da organização e exceções por categoria.
  .get("/me/expiry-settings", async ({ auth }) => withTenant(auth!.tenantId, async (tx) => {
    const [org] = await tx.select({ days: organizations.expiryFirstNoticeDays }).from(organizations).where(eq(organizations.id, auth!.tenantId));
    const rules = await tx.select({ categoryId: expiryRules.categoryId, categoryName: categories.name, firstNoticeDays: expiryRules.firstNoticeDays })
      .from(expiryRules).leftJoin(categories, eq(categories.id, expiryRules.categoryId))
      .where(eq(expiryRules.tenantId, auth!.tenantId)).orderBy(categories.name);
    return { data: { firstNoticeDays: org?.days ?? 30, rules } };
  }), { detail: { summary: "Avisos de validade", tags: ["Organizações"] } })

  .put("/me/expiry-settings", async ({ auth, body, set, request }) => {
    try {
      return await withTenant(auth!.tenantId, async (tx) => {
        const industries = await orgIndustries(tx, auth!.tenantId);
        const ids: string[] = [...new Set<string>(body.rules.map((r: { categoryId: string }) => r.categoryId))];
        const cats = ids.length ? await tx.select({ id: categories.id, industry: categories.industry }).from(categories).where(inArray(categories.id, ids)) : [];
        const bad = ids.filter(id => !cats.some(c => c.id === id && categoryAvailable(c, industries)));
        if (bad.length) { set.status = 422; return { error: { code: "INVALID_CATEGORY", message: `Categoria não disponível: ${bad.join(", ")}.` } }; }
        await tx.update(organizations).set({ expiryFirstNoticeDays: body.firstNoticeDays }).where(eq(organizations.id, auth!.tenantId));
        await tx.delete(expiryRules).where(eq(expiryRules.tenantId, auth!.tenantId));
        if (body.rules.length) {
          await tx.insert(expiryRules).values(body.rules.map((r: { categoryId: string; firstNoticeDays: number }) => ({ tenantId: auth!.tenantId, categoryId: r.categoryId, firstNoticeDays: r.firstNoticeDays })));
        }
        await tx.insert(auditLogs).values({
          tenantId: auth!.tenantId, userId: auth!.userId, action: "EXPIRY_SETTINGS_UPDATED", resource: "organizations", resourceId: auth!.tenantId,
          metadata: JSON.stringify({ firstNoticeDays: body.firstNoticeDays, rules: body.rules }), ip: getClientIp(request),
        });
        return { data: { firstNoticeDays: body.firstNoticeDays, rules: body.rules } };
      });
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "UPDATE_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      firstNoticeDays: t.Integer({ minimum: 8, maximum: 365 }),
      rules: t.Array(t.Object({ categoryId: t.String(), firstNoticeDays: t.Integer({ minimum: 8, maximum: 365 }) }), { maxItems: 100 }),
    }),
    detail: { summary: "Alterar os avisos de validade", tags: ["Organizações"] },
  })

  // Modelos por setor (0047): ativa as categorias dos setores escolhidos; createSectors cria os
  // departamentos sugeridos que ainda não existam. Desativar um setor esconde as categorias dele
  // para novos identificadores; os já emitidos ficam como estão.
  .put("/me/industries", async ({ auth, body, set, request }) => {
    try {
      const result = await withTenant(auth!.tenantId, (tx) => setOrgIndustries(tx, {
        tenantId: auth!.tenantId, userId: auth!.userId, industries: body.industries, createSectors: body.createSectors ?? false, ip: getClientIp(request),
      }));
      return { data: result };
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "UPDATE_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      industries: t.Array(t.Union(INDUSTRY_IDS.map(id => t.Literal(id))), { maxItems: 4 }),
      createSectors: t.Optional(t.Boolean()),
    }),
    detail: { summary: "Setores de atividade da organização (modelos por setor)", tags: ["Organizações"] },
  });
