/**
 * Relatórios mensais (P1 nº 13): números da organização por mês, sector e categoria, em JSON e CSV.
 *
 * Tudo vem das tabelas que já existem (identificadores, documentos, assinaturas, fluxos,
 * auditoria). O mês é `AAAA-MM`; sem mês, é o mês corrente.
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { DB } from "../db";
import { auditLogs, categories, documents, identifiers, sectors, signatureRequests, workflowInstances } from "../db/schema";

export function monthRange(month: string | undefined, now = new Date()): { key: string; from: Date; to: Date } {
  const raw = (month ?? "").trim();
  const key = /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : now.toISOString().slice(0, 7);
  const [y, m] = key.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(y, m, 1));
  return { key, from, to };
}

export interface MonthlyReport {
  month: string;
  identifiers: { total: number; byStatus: Record<string, number> };
  documents: { total: number; uploaded: number };
  signatures: { completed: number };
  workflows: { approved: number; rejected: number };
  retention: { deleted: number };
  byCategory: Array<{ category: string; total: number }>;
  bySector: Array<{ sector: string; total: number }>;
  days: Array<{ day: string; identifiers: number }>;
}

export async function monthlyReport(tx: DB, tenantId: string, month?: string, now = new Date()): Promise<MonthlyReport> {
  const { key, from, to } = monthRange(month, now);
  const inMonth = and(eq(identifiers.tenantId, tenantId), gte(identifiers.createdAt, from), lt(identifiers.createdAt, to));

  const [total] = await tx.select({ n: sql<number>`count(*)` }).from(identifiers).where(inMonth);
  const byStatus = await tx.select({ status: identifiers.status, n: sql<number>`count(*)` })
    .from(identifiers).where(inMonth).groupBy(identifiers.status);
  const byCategory = await tx.select({ category: sql<string>`coalesce(${categories.name}, 'Sem categoria')`, n: sql<number>`count(*)` })
    .from(identifiers).leftJoin(categories, eq(categories.id, identifiers.categoryId))
    .where(inMonth).groupBy(categories.name).orderBy(sql`count(*) desc`).limit(10);
  const bySector = await tx.select({ sector: sql<string>`coalesce(${sectors.name}, 'Sem sector')`, n: sql<number>`count(*)` })
    .from(identifiers).leftJoin(sectors, eq(sectors.id, identifiers.sectorId))
    .where(inMonth).groupBy(sectors.name).orderBy(sql`count(*) desc`);
  const days = await tx.select({ day: sql<string>`to_char(${identifiers.createdAt}, 'YYYY-MM-DD')`, n: sql<number>`count(*)` })
    .from(identifiers).where(inMonth).groupBy(sql`to_char(${identifiers.createdAt}, 'YYYY-MM-DD')`);

  const [docTotal] = await tx.select({ n: sql<number>`count(*)` }).from(documents).where(eq(documents.tenantId, tenantId));
  const [docUploaded] = await tx.select({ n: sql<number>`count(*)` }).from(documents)
    .where(and(eq(documents.tenantId, tenantId), gte(documents.createdAt, from), lt(documents.createdAt, to)));

  const [signed] = await tx.select({ n: sql<number>`count(*)` }).from(signatureRequests)
    .where(and(eq(signatureRequests.tenantId, tenantId), eq(signatureRequests.status, "completed"),
      gte(signatureRequests.completedAt, from), lt(signatureRequests.completedAt, to)));

  const workflowCounts = await tx.select({ status: workflowInstances.status, n: sql<number>`count(*)` })
    .from(workflowInstances)
    .where(and(eq(workflowInstances.tenantId, tenantId), gte(workflowInstances.finishedAt, from), lt(workflowInstances.finishedAt, to)))
    .groupBy(workflowInstances.status);

  const [deleted] = await tx.select({ n: sql<number>`count(*)` }).from(auditLogs)
    .where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, "RETENTION_DOCUMENT_DELETED"),
      gte(auditLogs.createdAt, from), lt(auditLogs.createdAt, to)));

  const num = (v: unknown) => Number(v ?? 0);
  return {
    month: key,
    identifiers: { total: num(total?.n), byStatus: Object.fromEntries(byStatus.map((r) => [r.status, num(r.n)])) },
    documents: { total: num(docTotal?.n), uploaded: num(docUploaded?.n) },
    signatures: { completed: num(signed?.n) },
    workflows: {
      approved: num(workflowCounts.find((r) => r.status === "approved")?.n),
      rejected: num(workflowCounts.find((r) => r.status === "rejected")?.n),
    },
    retention: { deleted: num(deleted?.n) },
    byCategory: byCategory.map((r) => ({ category: r.category, total: num(r.n) })),
    bySector: bySector.map((r) => ({ sector: r.sector, total: num(r.n) })),
    days: days.map((r) => ({ day: r.day, identifiers: num(r.n) })).sort((a, b) => a.day.localeCompare(b.day)),
  };
}

/** Campo de CSV: aspas quando tem vírgula, aspas ou mudança de linha. */
export function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function reportToCsv(r: MonthlyReport): string {
  const lines: string[] = [`Relatorio DocID;${csvCell(r.month)}`, ""];
  lines.push("Resumo;Valor");
  lines.push(`Identificadores;${r.identifiers.total}`);
  for (const [status, n] of Object.entries(r.identifiers.byStatus)) lines.push(`${csvCell(`  ${status}`)};${n}`);
  lines.push(`Documentos;${r.documents.total}`);
  lines.push(`Documentos enviados no mes;${r.documents.uploaded}`);
  lines.push(`Assinaturas concluidas;${r.signatures.completed}`);
  lines.push(`Fluxos aprovados;${r.workflows.approved}`);
  lines.push(`Fluxos recusados;${r.workflows.rejected}`);
  lines.push(`Documentos eliminados pela retencao;${r.retention.deleted}`, "");
  lines.push("Categoria;Identificadores");
  for (const c of r.byCategory) lines.push(`${csvCell(c.category)};${c.total}`);
  lines.push("", "Sector;Identificadores");
  for (const s of r.bySector) lines.push(`${csvCell(s.sector)};${s.total}`);
  lines.push("", "Dia;Identificadores");
  for (const d of r.days) lines.push(`${d.day};${d.identifiers}`);
  return lines.join("\n");
}
