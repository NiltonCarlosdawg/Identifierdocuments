import { and, asc, eq } from "drizzle-orm";
import type { DB } from "../db";
import { documentComments, documents, users } from "../db/schema";

export interface CommentRow {
  id: string;
  documentId: string;
  authorUserId: string | null;
  authorEmail: string | null;
  authorName: string | null;
  body: string;
  source: "app" | "email";
  emailMessageId: string | null;
  createdAt: Date;
}

export async function addComment(tx: DB, input: {
  tenantId: string;
  documentId: string;
  authorUserId?: string | null;
  authorEmail?: string | null;
  body: string;
  source: "app" | "email";
  emailMessageId?: string | null;
}): Promise<CommentRow> {
  const [row] = await tx.insert(documentComments).values({
    tenantId: input.tenantId,
    documentId: input.documentId,
    authorUserId: input.authorUserId ?? null,
    authorEmail: input.authorEmail ?? null,
    body: input.body.slice(0, 4000),
    source: input.source,
    emailMessageId: input.emailMessageId ?? null,
  }).returning();
  let authorName: string | null = null;
  if (row.authorUserId) {
    const u = await tx.query.users.findFirst({ where: eq(users.id, row.authorUserId), columns: { fullName: true } });
    authorName = u?.fullName ?? null;
  }
  return { ...row, authorName, source: row.source as "app" | "email" };
}

export async function listComments(tx: DB, tenantId: string, documentId: string): Promise<CommentRow[]> {
  const rows = await tx.query.documentComments.findMany({
    where: and(eq(documentComments.tenantId, tenantId), eq(documentComments.documentId, documentId)),
    orderBy: [asc(documentComments.createdAt)],
  });
  const userIds = [...new Set(rows.map((r) => r.authorUserId).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (userIds.length) {
    const us = await tx.select({ id: users.id, fullName: users.fullName }).from(users).where(eq(users.tenantId, tenantId));
    for (const u of us) names.set(u.id, u.fullName);
  }
  return rows.map((r) => ({
    id: r.id,
    documentId: r.documentId,
    authorUserId: r.authorUserId,
    authorEmail: r.authorEmail,
    authorName: r.authorUserId ? (names.get(r.authorUserId) ?? null) : (r.authorEmail ?? null),
    body: r.body,
    source: r.source as "app" | "email",
    emailMessageId: r.emailMessageId,
    createdAt: r.createdAt,
  }));
}

export async function canAccessDocumentForComment(tx: DB, tenantId: string, documentId: string): Promise<boolean> {
  const doc = await tx.query.documents.findFirst({ where: and(eq(documents.id, documentId), eq(documents.tenantId, tenantId)) });
  return !!doc;
}