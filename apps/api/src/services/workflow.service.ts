/**
 * Fluxos de aprovação configuráveis (0057).
 *
 * Modelo → etapas por ordem. Cada etapa decide-se por papel (ORG_ADMIN, SECTOR_SUPERVISOR) ou por
 * uma pessoa. Uma instância num documento começa na etapa 1; aprovar avança, recusar fecha com
 * motivo. Tudo fica na auditoria e as pessoas certas recebem notificação.
 */
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import type { DB } from "../db";
import { lookupDb } from "../db";
import { withTenant } from "../db/withTenant";
import {
  auditLogs, documents, identifiers, notifications, organizations, roles, sectors, userRoles, users,
  workflowDecisions, workflowInstances, workflowSteps, workflowTemplates,
} from "../db/schema";
import { emitWebhook } from "./webhook.service";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { canAccessDocument } from "./attachment.service";
import { isTenantAdmin } from "./access-decision.service";
import { notify } from "./notification.service";

export type WorkflowError = { httpStatus: number; error: { code: string; message: string } };
type Result<T> = T | WorkflowError;
const fail = (httpStatus: number, code: string, message: string): WorkflowError => ({ httpStatus, error: { code, message } });

export const APPROVER_ROLES = ["ORG_ADMIN", "SECTOR_SUPERVISOR"] as const;
export type ApproverRole = (typeof APPROVER_ROLES)[number];

/** Quem pode decidir a etapa: o papel indicado, a pessoa indicada, ou um administrador. */
export function canDecideStep(
  roles_: string[], userId: string, step: { approverRole: string | null; approverUserId: string | null },
): boolean {
  if (isTenantAdmin(roles_)) return true;
  if (step.approverUserId) return step.approverUserId === userId;
  return step.approverRole ? roles_.includes(step.approverRole) : false;
}

/** Próxima etapa (posição) ou null quando não há mais. */
export function nextStepPosition(steps: Array<{ position: number }>, done: number): number | null {
  const remaining = steps.map((s) => s.position).filter((p) => p > done).sort((a, b) => a - b);
  return remaining[0] ?? null;
}

export async function listWorkflowTemplates(tx: DB, tenantId: string) {
  const templates = await tx.select().from(workflowTemplates).where(eq(workflowTemplates.tenantId, tenantId));
  const steps = await tx.select().from(workflowSteps).where(eq(workflowSteps.tenantId, tenantId)).orderBy(asc(workflowSteps.position));
  return templates.map((t) => ({ ...t, steps: steps.filter((s) => s.templateId === t.id) }));
}

export async function createWorkflowTemplate(
  tx: DB, auth: AuthPayload, tenantId: string,
  body: { name: string; categoryId?: string | null; steps: Array<{ name: string; approverRole?: ApproverRole; approverUserId?: string; dueDays?: number }> },
  clientIp: string | null,
): Promise<Result<{ template: typeof workflowTemplates.$inferSelect; steps: Array<typeof workflowSteps.$inferSelect> }>> {
  const roles_ = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!isTenantAdmin(roles_)) return fail(403, "FORBIDDEN", "Só um administrador cria fluxos.");
  const name = body.name?.trim().slice(0, 120);
  if (!name) return fail(400, "NAME_REQUIRED", "Dê um nome ao fluxo.");
  if (!Array.isArray(body.steps) || body.steps.length === 0 || body.steps.length > 10) {
    return fail(400, "INVALID_STEPS", "O fluxo tem de ter entre 1 e 10 etapas.");
  }
  for (const step of body.steps) {
    if (!step.name?.trim()) return fail(400, "INVALID_STEPS", "Cada etapa precisa de um nome.");
    if (!step.approverRole && !step.approverUserId) return fail(400, "INVALID_STEPS", "Cada etapa precisa de um papel ou de uma pessoa.");
    if (step.approverRole && !APPROVER_ROLES.includes(step.approverRole)) return fail(400, "INVALID_STEPS", "Papel inválido.");
    if (step.approverUserId) {
      const [u] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, step.approverUserId), eq(users.tenantId, tenantId)));
      if (!u) return fail(400, "INVALID_STEPS", "Uma das pessoas indicadas não pertence à organização.");
    }
  }
  const [template] = await tx.insert(workflowTemplates).values({
    tenantId, name, categoryId: body.categoryId || null, createdBy: auth.userId,
  }).returning();
  const steps = await tx.insert(workflowSteps).values(body.steps.map((s, index) => ({
    tenantId, templateId: template.id, position: index + 1, name: s.name.trim().slice(0, 120),
    approverRole: s.approverRole ?? null, approverUserId: s.approverUserId ?? null,
    dueDays: s.dueDays ? Math.min(Math.max(s.dueDays, 1), 365) : null,
  }))).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "WORKFLOW_TEMPLATE_CREATED", resource: "workflow_templates", resourceId: template.id,
    metadata: JSON.stringify({ name, steps: steps.length }), ip: clientIp ?? "",
  });
  return { template, steps };
}

export async function updateWorkflowTemplate(
  tx: DB, auth: AuthPayload, tenantId: string, templateId: string,
  body: { name?: string; active?: boolean }, clientIp: string | null,
): Promise<Result<{ template: typeof workflowTemplates.$inferSelect }>> {
  const roles_ = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!isTenantAdmin(roles_)) return fail(403, "FORBIDDEN", "Só um administrador altera fluxos.");
  const [t] = await tx.select().from(workflowTemplates).where(and(eq(workflowTemplates.id, templateId), eq(workflowTemplates.tenantId, tenantId)));
  if (!t) return fail(404, "NOT_FOUND", "Fluxo não encontrado.");
  const patch: Record<string, unknown> = {};
  if (typeof body.name === "string") { const n = body.name.trim().slice(0, 120); if (!n) return fail(400, "NAME_REQUIRED", "Dê um nome ao fluxo."); patch.name = n; }
  if (typeof body.active === "boolean") patch.active = body.active;
  if (Object.keys(patch).length === 0) return { template: t };
  const [updated] = await tx.update(workflowTemplates).set(patch).where(eq(workflowTemplates.id, templateId)).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "WORKFLOW_TEMPLATE_UPDATED", resource: "workflow_templates", resourceId: templateId,
    metadata: JSON.stringify(patch), ip: clientIp ?? "",
  });
  return { template: updated };
}

export async function deleteWorkflowTemplate(
  tx: DB, auth: AuthPayload, tenantId: string, templateId: string, clientIp: string | null,
): Promise<Result<{ deleted: true }>> {
  const roles_ = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!isTenantAdmin(roles_)) return fail(403, "FORBIDDEN", "Só um administrador apaga fluxos.");
  const [t] = await tx.select().from(workflowTemplates).where(and(eq(workflowTemplates.id, templateId), eq(workflowTemplates.tenantId, tenantId)));
  if (!t) return fail(404, "NOT_FOUND", "Fluxo não encontrado.");
  // Não apagar se houver instância a decorrer.
  const running = await tx.select({ id: workflowInstances.id }).from(workflowInstances)
    .where(and(eq(workflowInstances.templateId, templateId), eq(workflowInstances.tenantId, tenantId), eq(workflowInstances.status, "running")));
  if (running.length > 0) return fail(409, "IN_USE", "Há um fluxo a decorrer com este modelo. Termine-o primeiro.");
  await tx.delete(workflowTemplates).where(eq(workflowTemplates.id, templateId));
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "WORKFLOW_TEMPLATE_DELETED", resource: "workflow_templates", resourceId: templateId,
    metadata: JSON.stringify({ name: t.name }), ip: clientIp ?? "",
  });
  return { deleted: true };
}

/** Escalonamento por prazo: avisa quem tem de decidir quando a etapa ultrapassa dueDays. */
export async function runWorkflowEscalation(now: Date, onlyOrg?: string): Promise<number> {
  const DAY = 86_400_000;
  const orgs = onlyOrg ? [{ id: onlyOrg }] : await lookupDb.select({ id: organizations.id }).from(organizations);
  let sent = 0;
  for (const org of orgs) {
    try {
      sent += await withTenant(org.id, async (tx) => {
        const instances = await tx.select().from(workflowInstances)
          .where(and(eq(workflowInstances.tenantId, org.id), eq(workflowInstances.status, "running")));
        if (instances.length === 0) return 0;
        const steps = await tx.select().from(workflowSteps).where(eq(workflowSteps.tenantId, org.id));
        const decisions = instances.length
          ? await tx.select().from(workflowDecisions).where(and(eq(workflowDecisions.tenantId, org.id), inArray(workflowDecisions.instanceId, instances.map((i) => i.id))))
          : [];
        const startOfDay = new Date(now.getTime() - 20 * 3_600_000);
        let n = 0;
        for (const inst of instances) {
          const step = steps.find((s) => s.templateId === inst.templateId && s.position === inst.currentPosition);
          if (!step || !step.dueDays) continue;
          const lastDecision = decisions
            .filter((d) => d.instanceId === inst.id)
            .sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime())[0];
          const stepStart = lastDecision?.decidedAt ?? inst.startedAt;
          const dueDate = new Date(stepStart.getTime() + step.dueDays * DAY);
          if (now <= dueDate) continue;
          // Quem já foi avisado nas últimas 20 h não recebe outro.
          const approvers = await approversForStep(tx, org.id, step, null);
          // tentar obter sectorId do documento
          const [docRow] = await tx.select({ sectorId: identifiers.sectorId }).from(documents)
            .innerJoin(identifiers, eq(identifiers.id, documents.identifierId))
            .where(eq(documents.id, inst.documentId));
          const realApprovers = await approversForStep(tx, org.id, step, docRow?.sectorId ?? null);
          const recent = new Set((await tx.select({ userId: notifications.userId }).from(notifications)
            .where(and(inArray(notifications.userId, realApprovers), eq(notifications.type, "workflow:overdue"), gte(notifications.createdAt, startOfDay))))
            .map((r) => r.userId));
          for (const userId of realApprovers) {
            if (recent.has(userId)) continue;
            await notify(tx, {
              tenantId: org.id, userId, type: "workflow:overdue",
              payload: { instanceId: inst.id, documentId: inst.documentId, step: step.name, title: inst.title, dueDays: step.dueDays },
            });
            n++;
          }
        }
        return n;
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn("[WORKFLOW_ESCALATION] Falha numa organização.", err);
    }
  }
  return sent;
}

async function approversForStep(tx: DB, tenantId: string, step: typeof workflowSteps.$inferSelect, sectorId: string | null) {
  if (step.approverUserId) return [step.approverUserId];
  const rows = await tx.select({ id: users.id }).from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(eq(users.tenantId, tenantId), eq(roles.name, step.approverRole!)));
  const ids = rows.map((r) => r.id);
  // O supervisor do sector também pode decidir, mesmo sem o papel atribuído.
  if (step.approverRole === "SECTOR_SUPERVISOR" && sectorId) {
    const [sector] = await tx.select({ supervisorId: sectors.supervisorId }).from(sectors).where(eq(sectors.id, sectorId));
    if (sector?.supervisorId) ids.push(sector.supervisorId);
  }
  return [...new Set(ids)];
}

export async function startWorkflow(
  tx: DB, auth: AuthPayload, tenantId: string, documentId: string,
  body: { templateId: string; title?: string }, clientIp: string | null,
): Promise<Result<typeof workflowInstances.$inferSelect>> {
  const doc = await tx.query.documents.findFirst({
    where: and(eq(documents.id, documentId), eq(documents.tenantId, tenantId)),
    with: { identifier: true },
  });
  if (!doc) return fail(404, "NOT_FOUND", "Documento não encontrado.");
  const access = await canAccessDocument(tx, auth, doc.identifier?.sectorId ?? null, doc.identifier?.visibility ?? null, doc.id, doc.uploadedBy);
  if (!access.allowed) return fail(403, "FORBIDDEN", "Sem acesso a este documento.");

  const [template] = await tx.select().from(workflowTemplates).where(and(
    eq(workflowTemplates.id, body.templateId), eq(workflowTemplates.tenantId, tenantId), eq(workflowTemplates.active, true),
  ));
  if (!template) return fail(404, "NOT_FOUND", "Fluxo não encontrado ou inactivo.");
  const steps = await tx.select().from(workflowSteps).where(and(
    eq(workflowSteps.templateId, template.id), eq(workflowSteps.tenantId, tenantId),
  )).orderBy(asc(workflowSteps.position));
  if (steps.length === 0) return fail(400, "EMPTY_WORKFLOW", "Este fluxo não tem etapas.");

  const running = await tx.select({ id: workflowInstances.id }).from(workflowInstances).where(and(
    eq(workflowInstances.documentId, documentId), eq(workflowInstances.tenantId, tenantId), eq(workflowInstances.status, "running"),
  ));
  if (running.length > 0) return fail(409, "ALREADY_RUNNING", "Este documento já tem um fluxo a decorrer.");

  const [instance] = await tx.insert(workflowInstances).values({
    tenantId, documentId, templateId: template.id, startedBy: auth.userId,
    title: body.title?.trim().slice(0, 200) || template.name,
  }).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "WORKFLOW_STARTED", resource: "workflow_instances", resourceId: instance.id,
    metadata: JSON.stringify({ documentId, templateId: template.id }), ip: clientIp ?? "",
  });
  for (const userId of await approversForStep(tx, tenantId, steps[0], doc.identifier?.sectorId ?? null)) {
    await notify(tx, {
      tenantId, userId, type: "workflow_step",
      payload: { instanceId: instance.id, documentId, step: steps[0].name, title: instance.title },
    });
  }
  return instance;
}

export async function decideWorkflow(
  tx: DB, auth: AuthPayload, tenantId: string, instanceId: string,
  body: { decision: "approved" | "rejected"; notes?: string }, clientIp: string | null, now = new Date(),
): Promise<Result<{ instanceId: string; status: string; nextStep?: string }>> {
  const [instance] = await tx.select().from(workflowInstances)
    .where(and(eq(workflowInstances.id, instanceId), eq(workflowInstances.tenantId, tenantId)));
  if (!instance) return fail(404, "NOT_FOUND", "Fluxo não encontrado.");
  const [docRow] = await tx.select({ sectorId: identifiers.sectorId }).from(documents)
    .innerJoin(identifiers, eq(identifiers.id, documents.identifierId))
    .where(eq(documents.id, instance.documentId));
  if (instance.status !== "running") return fail(400, "NOT_RUNNING", "Este fluxo já terminou.");

  const steps = await tx.select().from(workflowSteps).where(and(
    eq(workflowSteps.templateId, instance.templateId), eq(workflowSteps.tenantId, tenantId),
  )).orderBy(asc(workflowSteps.position));
  const step = steps.find((s) => s.position === instance.currentPosition);
  if (!step) return fail(409, "NO_STEP", "A etapa actual não existe.");

  const roles_ = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!canDecideStep(roles_, auth.userId, step)) return fail(403, "FORBIDDEN", "Não é quem decide esta etapa.");

  if (body.decision === "rejected" && !body.notes?.trim()) {
    return fail(400, "REASON_REQUIRED", "Diga por que motivo recusa.");
  }
  const decidedAt = now;
  await tx.insert(workflowDecisions).values({
    tenantId, instanceId, stepId: step.id, position: step.position, decidedBy: auth.userId,
    decision: body.decision, notes: body.notes?.trim().slice(0, 1000) || null, decidedAt,
  }).onConflictDoNothing();

  if (body.decision === "rejected") {
    await tx.update(workflowInstances).set({ status: "rejected", finishedAt: decidedAt }).where(eq(workflowInstances.id, instanceId));
    await tx.insert(auditLogs).values({
      tenantId, userId: auth.userId, action: "WORKFLOW_REJECTED", resource: "workflow_instances", resourceId: instanceId,
      metadata: JSON.stringify({ step: step.name, notes: body.notes ?? null }), ip: clientIp ?? "",
    });
    await emitWebhook(tx, tenantId, "workflow.rejected", {
      instanceId, documentId: instance.documentId, step: step.name, notes: body.notes ?? null,
    });
    await notify(tx, {
      tenantId, userId: instance.startedBy, type: "workflow_rejected",
      payload: { instanceId, documentId: instance.documentId, step: step.name, notes: body.notes ?? null },
    });
    return { instanceId, status: "rejected" };
  }

  const nextPosition = nextStepPosition(steps, step.position);
  if (!nextPosition) {
    await tx.update(workflowInstances).set({ status: "approved", finishedAt: decidedAt }).where(eq(workflowInstances.id, instanceId));
    await tx.insert(auditLogs).values({
      tenantId, userId: auth.userId, action: "WORKFLOW_APPROVED", resource: "workflow_instances", resourceId: instanceId,
      metadata: JSON.stringify({ steps: steps.length }), ip: clientIp ?? "",
    });
    await emitWebhook(tx, tenantId, "workflow.approved", { instanceId, documentId: instance.documentId, title: instance.title });
    await notify(tx, {
      tenantId, userId: instance.startedBy, type: "workflow_approved",
      payload: { instanceId, documentId: instance.documentId, title: instance.title },
    });
    return { instanceId, status: "approved" };
  }

  const next = steps.find((s) => s.position === nextPosition)!;
  await tx.update(workflowInstances).set({ currentPosition: nextPosition }).where(eq(workflowInstances.id, instanceId));
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "WORKFLOW_STEP_APPROVED", resource: "workflow_instances", resourceId: instanceId,
    metadata: JSON.stringify({ step: step.name, next: next.name }), ip: clientIp ?? "",
  });
  for (const userId of await approversForStep(tx, tenantId, next, docRow?.sectorId ?? null)) {
    await notify(tx, {
      tenantId, userId, type: "workflow_step",
      payload: { instanceId, documentId: instance.documentId, step: next.name, title: instance.title },
    });
  }
  return { instanceId, status: "running", nextStep: next.name };
}

export async function listDocumentWorkflows(tx: DB, tenantId: string, documentId: string) {
  const instances = await tx.select().from(workflowInstances).where(and(
    eq(workflowInstances.tenantId, tenantId), eq(workflowInstances.documentId, documentId),
  ));
  if (instances.length === 0) return [];
  const decisions = await tx.select().from(workflowDecisions).where(and(
    eq(workflowDecisions.tenantId, tenantId), inArray(workflowDecisions.instanceId, instances.map((i) => i.id)),
  ));
  const steps = await tx.select().from(workflowSteps).where(eq(workflowSteps.tenantId, tenantId));
  return instances.map((i) => ({
    ...i,
    steps: steps.filter((s) => s.templateId === i.templateId),
    decisions: decisions.filter((d) => d.instanceId === i.id),
  }));
}

/** Fluxos à espera de decisão desta pessoa (papel ou pessoa indicada). */
export async function pendingWorkflows(tx: DB, auth: AuthPayload, tenantId: string) {
  const roles_ = await getFreshRoles(auth.userId, auth.tenantId, tx);
  const steps = await tx.select().from(workflowSteps).where(eq(workflowSteps.tenantId, tenantId));
  const instances = await tx.select({
    id: workflowInstances.id, documentId: workflowInstances.documentId, currentPosition: workflowInstances.currentPosition,
    title: workflowInstances.title, startedAt: workflowInstances.startedAt, templateId: workflowInstances.templateId,
    identifier: identifiers.identifier,
  }).from(workflowInstances)
    .innerJoin(documents, eq(documents.id, workflowInstances.documentId))
    .innerJoin(identifiers, eq(identifiers.id, documents.identifierId))
    .where(and(eq(workflowInstances.tenantId, tenantId), eq(workflowInstances.status, "running")));

  return instances.filter((i) => {
    const step = steps.find((s) => s.templateId === i.templateId && s.position === i.currentPosition);
    return step ? canDecideStep(roles_, auth.userId, step) : false;
  }).map((i) => {
    const step = steps.find((s) => s.templateId === i.templateId && s.position === i.currentPosition)!;
    return { ...i, stepName: step.name, dueDays: step.dueDays };
  });
}

