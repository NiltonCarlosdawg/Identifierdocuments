import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { DB } from "../db";
import { categories, organizations, sectors, auditLogs } from "../db/schema";
import { isIndustryId, missingSectors, type IndustryId } from "../lib/industries";

/** Setores de atividade ativos na organização (valores desconhecidos são ignorados). */
export async function orgIndustries(tx: DB, tenantId: string): Promise<IndustryId[]> {
  const [org] = await tx.select({ industries: organizations.industries }).from(organizations).where(eq(organizations.id, tenantId));
  return (org?.industries ?? []).filter(isIndustryId);
}

/** Condição SQL: categorias gerais + as dos setores da organização. */
export function visibleCategoriesWhere(industries: readonly IndustryId[]) {
  return industries.length ? or(isNull(categories.industry), inArray(categories.industry, [...industries])) : isNull(categories.industry);
}

/** A categoria pode ser usada pela organização? (as de um setor só se esse setor estiver ativo) */
export function categoryAvailable(cat: { industry: string | null }, industries: readonly IndustryId[]): boolean {
  return cat.industry === null || (industries as readonly string[]).includes(cat.industry);
}

/** Categorias dos setores da organização, para o classificador as conhecer. */
export async function industryCategories(tx: DB, industries: readonly IndustryId[]) {
  if (!industries.length) return [];
  return tx.select({ id: categories.id, name: categories.name, group: categories.group })
    .from(categories).where(inArray(categories.industry, [...industries]));
}

/** Define os setores de atividade e, se pedido, cria os departamentos sugeridos que faltam. */
export async function setOrgIndustries(tx: DB, e: {
  tenantId: string; userId: string | null; industries: IndustryId[]; createSectors: boolean; ip?: string | null;
}) {
  const unique = [...new Set(e.industries)];
  await tx.update(organizations).set({ industries: unique }).where(eq(organizations.id, e.tenantId));
  let created: { name: string; code: string }[] = [];
  if (e.createSectors && unique.length) {
    const existing = await tx.select({ name: sectors.name, code: sectors.code }).from(sectors).where(eq(sectors.tenantId, e.tenantId));
    created = missingSectors(unique, existing);
    if (created.length) await tx.insert(sectors).values(created.map(s => ({ tenantId: e.tenantId, name: s.name, code: s.code })));
  }
  if (e.userId) {
    await tx.insert(auditLogs).values({
      tenantId: e.tenantId, userId: e.userId, action: "INDUSTRIES_UPDATED", resource: "organizations", resourceId: e.tenantId,
      metadata: JSON.stringify({ industries: unique, sectorsCreated: created.map(s => s.code) }), ip: e.ip ?? null,
    });
  }
  return { industries: unique, sectorsCreated: created };
}
