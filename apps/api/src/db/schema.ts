import { pgTable, uuid, text, integer, boolean, timestamp, jsonb, uniqueIndex, index, primaryKey, bigserial, bigint, real, date, numeric, smallint } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

export const plans = pgTable("plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  price: integer("price").notNull(),
  maxUsers: integer("max_users").notNull(),
  monthlyOnlineIdentifiers: integer("monthly_online_identifiers").notNull(),
  offlineBudgetPerMachine: integer("offline_budget_per_machine").notNull(),
  /** Funcionalidades incluídas (0052, lib/plan-features.ts). */
  features: text("features").array().notNull().default([]),
  /** Identificadores por utilizador e por mês (0052); null = só conta o limite da organização. */
  monthlyIdentifiersPerUser: integer("monthly_identifiers_per_user"),
  /** E-mails por mês da organização (0067); null = sem limite. */
  monthlyEmails: integer("monthly_emails"),
  isFree: boolean("is_free").notNull().default(false),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  identifierPrefix: text("identifier_prefix").notNull().default("VL"),
  /** Primeiro aviso de validade, em dias (0048); as categorias podem ter outro (expiry_rules). */
  expiryFirstNoticeDays: smallint("expiry_first_notice_days").notNull().default(30),
  /** Setores de atividade (0047): ativam as categorias desses modelos (lib/industries.ts). */
  industries: text("industries").array().notNull().default([]),
  /** Categoria dos documentos recebidos por WhatsApp (0056); null = captura desligada. */
  whatsappInboundCategoryId: text("whatsapp_inbound_category_id").references(() => categories.id),
  planId: uuid("plan_id").notNull().references(() => plans.id),
  subscriptionStatus: text("subscription_status", { enum: ["free","paid","expired","suspended"] }).notNull().default("free"),
  subscriptionExpiresAt: timestamp("subscription_expires_at", { withTimezone: true }),
  licenseNumber: text("license_number"),
  licenseIssuedAt: timestamp("license_issued_at", { withTimezone: true }),
  licenseValidUntil: timestamp("license_valid_until", { withTimezone: true }),
  licenseMaxUsers: integer("license_max_users"),
  licenseStatus: text("license_status", { enum: ["active", "suspended"] }).notNull().default("active"),
  licenseUpdatedAt: timestamp("license_updated_at", { withTimezone: true }),
  isActive: boolean("is_active").notNull().default(true),
  termsAccepted: boolean("terms_accepted").notNull().default(false),
  termsAcceptedAt: timestamp("terms_accepted_at"),
  /** O assistente de IA pode ler o texto dos documentos (migração 0042; enviado para a Groq, EUA). */
  aiDocumentText: boolean("ai_document_text").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const providerUsers = pgTable("provider_users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const orders = pgTable("orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Sem organização: pedido de um cliente novo (company_name obrigatório, ver migração 0030).
  tenantId: uuid("tenant_id").references(() => organizations.id),
  companyName: text("company_name"),
  contactName: text("contact_name"),
  planId: uuid("plan_id").notNull().references(() => plans.id),
  paymentMethod: text("payment_method", { enum: ["multicaixa", "transfer", "send_order"] }).notNull(),
  phone: text("phone"),
  contactEmail: text("contact_email"),
  status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull().default("pending"),
  rejectReason: text("reject_reason"),
  checkoutJti: text("checkout_jti").notNull(),
  decidedAt: timestamp("decided_at"),
  decidedBy: uuid("decided_by").references(() => providerUsers.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("orders_tenant_idx").on(t.tenantId),
  index("orders_status_idx").on(t.status),
  uniqueIndex("orders_checkout_jti_uidx").on(t.checkoutJti),
] }) );

export const licenses = pgTable("licenses", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id).unique(),
  licenseNumber: text("license_number").notNull().unique(),
  planId: uuid("plan_id").references(() => plans.id),
  maxUsers: integer("max_users"),
  status: text("status", { enum: ["trial", "active", "expired", "suspended"] }).notNull().default("trial"),
  validUntil: timestamp("valid_until", { withTimezone: true }),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid("updated_by").references(() => providerUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("licenses_status_idx").on(t.status),
] }) );

export const sectors = pgTable("sectors", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  name: text("name").notNull(),
  code: text("code").notNull(),
  // Nota: o FK sectors.supervisor_id -> users.id existe na BD, mas o .references()
  // foi removido aqui porque a dependência circular de tipos (sectors <-> users)
  // fazia o TypeScript degradar todas as relações para Record<string, any>.
  // Se voltares a adicionar .references(), os tipos das relações deixam de funcionar.
  supervisorId: uuid("supervisor_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  uniqueIndex("sectors_tenant_code_idx").on(t.tenantId, t.code),
  index("sectors_tenant_idx").on(t.tenantId),
] }) );

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  sectorId: uuid("sector_id").references(() => sectors.id),
  email: text("email").notNull(),
  passwordHash: text("password_hash").notNull(),
  fullName: text("full_name").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  notificationPreferences: jsonb("notification_preferences").notNull().default("{}"),
  language: text("language").notNull().default("pt"),
  // WhatsApp (migração 0043): número com consentimento e confirmado por código.
  whatsappPhone: text("whatsapp_phone"),
  whatsappOptInAt: timestamp("whatsapp_opt_in_at", { withTimezone: true }),
  whatsappVerifiedAt: timestamp("whatsapp_verified_at", { withTimezone: true }),
  whatsappOptOutAt: timestamp("whatsapp_opt_out_at", { withTimezone: true }),
  whatsappCodeHash: text("whatsapp_code_hash"),
  whatsappCodeExpiresAt: timestamp("whatsapp_code_expires_at", { withTimezone: true }),
  whatsappCodeAttempts: smallint("whatsapp_code_attempts").notNull().default(0),
  /** Tokens emitidos antes deste instante já não podem ser renovados (mudança/reposição de password). */
  tokensValidAfter: timestamp("tokens_valid_after", { withTimezone: true }).notNull().defaultNow(),
  /** Verificação em dois passos (0049): segredo TOTP cifrado (secret-box), ligado/desligado, último passo usado, hashes de recuperação (JSON). */
  totpSecret: text("totp_secret"),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  totpEnabledAt: timestamp("totp_enabled_at"),
  totpLastStep: bigint("totp_last_step", { mode: "number" }),
  totpRecoveryHashes: text("totp_recovery_hashes"),
  emailMfaEnabled: boolean("email_mfa_enabled").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  uniqueIndex("users_tenant_email_idx").on(t.tenantId, t.email),
] }) );

export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  purpose: text("purpose", { enum: ["reset", "login", "mfa"] }).notNull().default("reset"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  uniqueIndex("password_reset_token_hash_idx").on(t.tokenHash),
  uniqueIndex("password_reset_tokens_user_purpose_active_idx").on(t.userId, t.purpose).where(sql`used_at IS NULL`),
] }) );

export const roles = pgTable("roles", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").references(() => organizations.id),
  name: text("name").notNull(),
  isSystem: boolean("is_system").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  uniqueIndex("roles_tenant_name_idx").on(t.tenantId, t.name),
] }) );

export const rolePermissions = pgTable("role_permissions", {
  id: uuid("id").primaryKey().defaultRandom(),
  roleId: uuid("role_id").notNull().references(() => roles.id),
  resource: text("resource").notNull(),
  action: text("action").notNull(),
}, (t) => ({ indexes: [
  uniqueIndex("role_perm_unique_idx").on(t.roleId, t.resource, t.action),
] }) );

export const userRoles = pgTable("user_roles", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  roleId: uuid("role_id").notNull().references(() => roles.id),
  sectorId: uuid("sector_id").references(() => sectors.id),
  grantedBy: uuid("granted_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  uniqueIndex("user_role_unique_idx").on(t.userId, t.roleId),
] }) );

export const categories = pgTable("categories", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  group: text("group").notNull(),
  prefix: text("prefix").notNull().unique(),
  defaultVisibility: text("default_visibility", { enum: ["public", "sector_only", "creator_only"] }).notNull().default("public"),
  requiresSequential: boolean("requires_sequential").notNull().default(false),
  /** Modelo de setor de atividade (0047): NULL = categoria geral, visível a todas as organizações. */
  industry: text("industry", { enum: ["construcao", "saude", "ensino", "advocacia"] }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const identifiers = pgTable("identifiers", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  sectorId: uuid("sector_id").notNull().references(() => sectors.id),
  categoryId: text("category_id").notNull().references(() => categories.id),
  identifier: text("identifier").notNull(),
  sequence: integer("sequence").notNull(),
  issuedTo: text("issued_to"),
  description: text("description"),
  visibility: text("visibility", { enum: ["public", "sector_only", "creator_only"] }).notNull().default("public"),
  status: text("status", { enum: ["draft", "active", "attached", "cancelled"] }).notNull().default("draft"),
  origin: text("origin", { enum: ["digital", "physical"] }).notNull().default("digital"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  // QR de autenticidade (migração 0038): revogação e substituição (semana 3)
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedReason: text("revoked_reason"),
  revokedReasonPublic: boolean("revoked_reason_public").notNull().default(false),
  revokedBy: uuid("revoked_by").references(() => users.id),
  supersededBy: text("superseded_by"),
  // Campos do documento (migração 0041): identifier-fields.service.ts
  counterparty: text("counterparty"),
  counterpartyNif: text("counterparty_nif"),
  /** Decimal em texto ("125000.00"): o pg devolve numeric como string, sem perder cêntimos. */
  amount: numeric("amount", { precision: 18, scale: 2 }),
  currency: text("currency", { enum: ["AOA", "USD", "EUR"] }),
  /** AAAA-MM-DD */
  validUntil: date("valid_until", { mode: "string" }),
  expiryStage: smallint("expiry_stage").notNull().default(0),
  // API de integração (0050): sistema de origem e referência nele ("suafatura", "FT A2026/63").
  externalSystem: text("external_system"),
  externalRef: text("external_ref"),
}, (t) => ({ indexes: [
  index("identifiers_tenant_idx").on(t.tenantId),
  index("identifiers_status_idx").on(t.status),
  index("identifiers_created_idx").on(t.createdAt),
  index("identifiers_creator_month_idx").on(t.tenantId, t.createdBy, t.createdAt),
  uniqueIndex("identifiers_tenant_identifier_idx").on(t.tenantId, t.identifier),
] }) );

export const idempotencyRecords = pgTable("idempotency_records", {
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  idempotencyKey: text("idempotency_key").notNull(),
  result: jsonb("result").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.tenantId, t.idempotencyKey] }),
}));

export const documents = pgTable("documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  identifierId: uuid("identifier_id").notNull().references(() => identifiers.id),
  kind: text("kind", { enum: ["primary", "attachment"] }).notNull().default("primary"),
  label: text("label"),
  /** JSON array de strings (tags de perfil: urgente, assinado, custom, …). */
  tags: text("tags").notNull().default("[]"),
  uploadedBy: uuid("uploaded_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("documents_tenant_idx").on(t.tenantId),
  index("documents_identifier_idx").on(t.identifierId),
  uniqueIndex("documents_one_primary_per_identifier_idx").on(t.identifierId).where(sql`kind = 'primary'`),
] }) );

export const documentVersions = pgTable("document_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  documentId: uuid("document_id").notNull().references(() => documents.id),
  version: integer("version").notNull(),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  filePath: text("file_path").notNull(),
  fileSize: integer("file_size").notNull(),
  extractedText: text("extracted_text"),
  /** Texto completo (migração 0040), até 100 000 caracteres; pesquisável por content_tsv. */
  contentText: text("content_text"),
  textSource: text("text_source", { enum: ["extracted", "ocr", "none"] }),
  ocrClaimedAt: timestamp("ocr_claimed_at", { withTimezone: true }),
  uploadedBy: uuid("uploaded_by").references(() => users.id),
  uploadSource: text("upload_source", { enum: ["manual", "scanner", "sync", "integration"] }).notNull().default("manual"),
  isCurrent: boolean("is_current").notNull().default(false),
  /** SHA-256 do ficheiro (migração 0039): a verificação pública compara ficheiros recebidos. */
  sha256: text("sha256"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("document_versions_tenant_idx").on(t.tenantId),
  index("document_versions_document_idx").on(t.documentId),
  uniqueIndex("document_versions_doc_version_uidx").on(t.documentId, t.version),
  uniqueIndex("document_versions_one_current_idx").on(t.documentId).where(sql`is_current = true`),
] }) );

export const documentAccessRequests = pgTable("document_access_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  documentId: uuid("document_id").notNull().references(() => documents.id),
  requesterId: uuid("requester_id").notNull().references(() => users.id),
  status: text("status", { enum: ["pending", "approved", "denied", "cancelled"] }).notNull().default("pending"),
  resolvedBy: uuid("resolved_by").references(() => users.id),
  resolvedAt: timestamp("resolved_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("dar_tenant_idx").on(t.tenantId),
  index("dar_document_idx").on(t.documentId),
  index("dar_requester_idx").on(t.requesterId),
  index("dar_status_idx").on(t.status),
] }) );

export const documentShares = pgTable("document_shares", {
  id: uuid("id").primaryKey().defaultRandom(),
  documentId: uuid("document_id").notNull().references(() => documents.id),
  sharedBy: uuid("shared_by").notNull().references(() => users.id),
  sharedWithSectorId: uuid("shared_with_sector_id").references(() => sectors.id),
  sharedWithUserId: uuid("shared_with_user_id").references(() => users.id),
  sourceRequestId: uuid("source_request_id").references(() => documentAccessRequests.id),
  // "pending_approval": partilha cross-sector criada mas ainda sem aprovação do
  // supervisor do sector destino — não deve conceder acesso enquanto não passar a "active".
  status: text("status", { enum: ["pending_approval", "active"] }).notNull().default("active"),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("document_shares_document_idx").on(t.documentId),
  index("document_shares_user_idx").on(t.sharedWithUserId),
  index("document_shares_sector_idx").on(t.sharedWithSectorId),
  index("document_shares_status_idx").on(t.status),
  index("document_shares_source_request_idx").on(t.sourceRequestId),
] }) );

export const approvals = pgTable("approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  documentId: uuid("document_id").notNull().references(() => documents.id),
  // Preenchido apenas para type="cross_sector": identifica a documentShares que esta
  // approval deve activar (status -> "active") quando for aprovada.
  shareId: uuid("share_id").references(() => documentShares.id),
  sectorId: uuid("sector_id").notNull().references(() => sectors.id),
  supervisorId: uuid("supervisor_id").references(() => users.id),
  requesterId: uuid("requester_id").references(() => users.id),
  type: text("type", { enum: ["cross_sector", "access_request"] }).notNull().default("cross_sector"),
  status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull().default("pending"),
  notes: text("notes"),
  requestedAt: timestamp("requested_at").notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at"),
}, (t) => ({ indexes: [
  index("approvals_tenant_idx").on(t.tenantId),
  index("approvals_status_idx").on(t.status),
  index("approvals_document_idx").on(t.documentId),
] }) );

/**
 * Pedidos de assinatura electrónica (0053). `documentSha256` guarda o hash da versão assinada e
 * `completionHash` o hash do registo de conclusão que o certificado PDF reproduz.
 */
export const signatureRequests = pgTable("signature_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  documentId: uuid("document_id").notNull().references(() => documents.id),
  versionId: uuid("version_id").references(() => documentVersions.id),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  title: text("title").notNull(),
  message: text("message"),
  status: text("status", { enum: ["pending", "completed", "declined", "cancelled", "expired"] }).notNull().default("pending"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull().defaultNow(),
  documentSha256: text("document_sha256"),
  completionHash: text("completion_hash"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("signature_requests_tenant_idx").on(t.tenantId, t.createdAt),
  index("signature_requests_document_idx").on(t.documentId),
] }) );

export const signatureSigners = pgTable("signature_signers", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  requestId: uuid("request_id").notNull().references(() => signatureRequests.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  email: text("email").notNull(),
  orderIndex: smallint("order_index").notNull().default(0),
  status: text("status", { enum: ["pending", "signed", "declined"] }).notNull().default("pending"),
  consentText: text("consent_text").notNull(),
  signedAt: timestamp("signed_at", { withTimezone: true }),
  declinedAt: timestamp("declined_at", { withTimezone: true }),
  declineReason: text("decline_reason"),
  signerIp: text("signer_ip"),
  signerAgent: text("signer_agent"),
  signatureKind: text("signature_kind", { enum: ["typed", "drawn"] }),
  signatureData: text("signature_data"),
  recordHash: text("record_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("signature_signers_request_idx").on(t.requestId, t.orderIndex),
  index("signature_signers_user_idx").on(t.userId, t.status),
] }) );

/** Políticas de retenção (0054): prazo por categoria, ou para toda a organização. */
export const retentionPolicies = pgTable("retention_policies", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  name: text("name").notNull(),
  categoryId: text("category_id").references(() => categories.id),
  retentionMonths: integer("retention_months").notNull(),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [index("retention_policies_tenant_idx").on(t.tenantId)] }) );

/** Bloqueio legal (0054): num documento ou num identificador inteiro. Activo enquanto released_at for nulo. */
export const legalHolds = pgTable("legal_holds", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  documentId: uuid("document_id").references(() => documents.id),
  identifierId: uuid("identifier_id").references(() => identifiers.id),
  reason: text("reason").notNull(),
  caseReference: text("case_reference"),
  placedBy: uuid("placed_by").notNull().references(() => users.id),
  placedAt: timestamp("placed_at", { withTimezone: true }).notNull().defaultNow(),
  releasedBy: uuid("released_by").references(() => users.id),
  releasedAt: timestamp("released_at", { withTimezone: true }),
}, (t) => ({ indexes: [index("legal_holds_tenant_idx").on(t.tenantId)] }) );

/** Revisão de eliminação (0054): criada pelo job diário quando o prazo de uma política termina. */
export const retentionReviews = pgTable("retention_reviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  documentId: uuid("document_id").references(() => documents.id),
  documentRef: text("document_ref"),
  policyId: uuid("policy_id").notNull().references(() => retentionPolicies.id),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  status: text("status", { enum: ["pending", "kept", "deleted", "cancelled"] }).notNull().default("pending"),
  decidedBy: uuid("decided_by").references(() => users.id),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  notes: text("notes"),
  nextReviewAt: timestamp("next_review_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [index("retention_reviews_tenant_idx").on(t.tenantId, t.status)] }) );

/** Fluxos de aprovação (0057): modelo, etapas, instâncias num documento e decisões. */
export const workflowTemplates = pgTable("workflow_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  name: text("name").notNull(),
  categoryId: text("category_id").references(() => categories.id),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [index("workflow_templates_tenant_idx").on(t.tenantId)] }) );

export const workflowSteps = pgTable("workflow_steps", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  templateId: uuid("template_id").notNull().references(() => workflowTemplates.id, { onDelete: "cascade" }),
  position: smallint("position").notNull(),
  name: text("name").notNull(),
  approverRole: text("approver_role", { enum: ["ORG_ADMIN", "SECTOR_SUPERVISOR"] }),
  approverUserId: uuid("approver_user_id").references(() => users.id),
  dueDays: smallint("due_days"),
}, (t) => ({ indexes: [index("workflow_steps_template_idx").on(t.templateId)] }) );

export const workflowInstances = pgTable("workflow_instances", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  templateId: uuid("template_id").notNull().references(() => workflowTemplates.id),
  status: text("status", { enum: ["running", "approved", "rejected", "cancelled"] }).notNull().default("running"),
  currentPosition: smallint("current_position").notNull().default(1),
  startedBy: uuid("started_by").notNull().references(() => users.id),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  title: text("title"),
}, (t) => ({ indexes: [index("workflow_instances_tenant_idx").on(t.tenantId, t.status)] }) );

export const workflowDecisions = pgTable("workflow_decisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  instanceId: uuid("instance_id").notNull().references(() => workflowInstances.id, { onDelete: "cascade" }),
  stepId: uuid("step_id").notNull().references(() => workflowSteps.id),
  position: smallint("position").notNull(),
  decidedBy: uuid("decided_by").notNull().references(() => users.id),
  decision: text("decision", { enum: ["approved", "rejected"] }).notNull(),
  notes: text("notes"),
  decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [index("workflow_decisions_instance_idx").on(t.instanceId)] }) );

/** Documentos recebidos por WhatsApp (0056): um registo por mensagem da Meta. */
export const whatsappInboundDocuments = pgTable("whatsapp_inbound_documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  waMessageId: text("wa_message_id").notNull(),
  fromPhone: text("from_phone").notNull(),
  mediaId: text("media_id").notNull(),
  mimeType: text("mime_type"),
  filename: text("filename"),
  caption: text("caption"),
  status: text("status", { enum: ["archived", "ignored", "error"] }).notNull().default("archived"),
  identifierId: uuid("identifier_id").references(() => identifiers.id),
  identifier: text("identifier"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [index("whatsapp_inbound_documents_tenant_idx").on(t.tenantId, t.createdAt)] }) );

/** Caixas de captura de e-mail (0055): endereço, segredo (hash) e categoria por omissão. */
export const emailCaptureAccounts = pgTable("email_capture_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  name: text("name").notNull(),
  address: text("address").notNull(),
  secretHash: text("secret_hash").notNull(),
  secretPrefix: text("secret_prefix").notNull(),
  defaultCategoryId: text("default_category_id").references(() => categories.id),
  defaultSectorId: uuid("default_sector_id").references(() => sectors.id),
  autoReply: boolean("auto_reply").notNull().default(false),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastReceivedAt: timestamp("last_received_at", { withTimezone: true }),
}, (t) => ({ indexes: [index("email_capture_accounts_tenant_idx").on(t.tenantId)] }) );

/** Regras de captura (0055): remetente/assunto → categoria e sector. */
export const emailCaptureRules = pgTable("email_capture_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  accountId: uuid("account_id").notNull().references(() => emailCaptureAccounts.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  priority: smallint("priority").notNull().default(100),
  senderContains: text("sender_contains"),
  subjectContains: text("subject_contains"),
  categoryId: text("category_id").notNull().references(() => categories.id),
  sectorId: uuid("sector_id").references(() => sectors.id),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [index("email_capture_rules_account_idx").on(t.accountId)] }) );

/** E-mails recebidos (0055): o mesmo message_id nunca é arquivado duas vezes. */
export const emailCaptureMessages = pgTable("email_capture_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  accountId: uuid("account_id").notNull().references(() => emailCaptureAccounts.id, { onDelete: "cascade" }),
  messageId: text("message_id").notNull(),
  fromAddress: text("from_address").notNull(),
  subject: text("subject"),
  receivedAt: timestamp("received_at", { withTimezone: true }),
  attachments: integer("attachments").notNull().default(0),
  archived: integer("archived").notNull().default(0),
  status: text("status", { enum: ["archived", "ignored", "error"] }).notNull().default("archived"),
  error: text("error"),
  resolvedIdentifier: text("resolved_identifier"),
  action: text("action", { enum: ["new_document", "new_version", "ignored"] }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [index("email_capture_messages_tenant_idx").on(t.tenantId, t.createdAt)] }) );

/** Comentários em documentos (0071): criados na app ou por resposta a e-mail de partilha. */
export const documentComments = pgTable("document_comments", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  authorUserId: uuid("author_user_id").references(() => users.id),
  authorEmail: text("author_email"),
  body: text("body").notNull(),
  source: text("source", { enum: ["app", "email"] }).notNull().default("app"),
  emailMessageId: text("email_message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("document_comments_document_idx").on(t.documentId, t.createdAt),
  index("document_comments_tenant_idx").on(t.tenantId, t.createdAt),
] }) );

/** Registo de respostas por e-mail processadas (0071). */
export const emailReplyMessages = pgTable("email_reply_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  messageId: text("message_id").notNull(),
  fromAddress: text("from_address").notNull(),
  subject: text("subject"),
  documentId: uuid("document_id").references(() => documents.id),
  status: text("status", { enum: ["processed", "ignored", "error"] }).notNull().default("processed"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [
  uniqueIndex("email_reply_messages_uidx").on(t.tenantId, t.messageId),
  index("email_reply_messages_tenant_idx").on(t.tenantId, t.createdAt),
] }) );

/** Chaves da API de integração (0050). Só o hash é guardado; a chave mostra-se uma vez. */
export const apiKeys = pgTable("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  name: text("name").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  scopes: text("scopes").array().notNull().default(sql`'{}'::text[]`),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at"),
  revokedAt: timestamp("revoked_at"),
  revokedBy: uuid("revoked_by").references(() => users.id),
}, (t) => ({ indexes: [index("api_keys_tenant_idx").on(t.tenantId)] }));

/** Ligações prontas a outros sistemas (0051): por agora, o SuaFatura. */
export const integrationConnections = pgTable("integration_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  provider: text("provider", { enum: ["suafatura"] }).notNull(),
  baseUrl: text("base_url").notNull(),
  apiKeyEnc: text("api_key_enc").notNull(),
  webhookSecretEnc: text("webhook_secret_enc"),
  webhookToken: text("webhook_token").notNull().unique(),
  categoryMap: jsonb("category_map").$type<Record<string, string>>().notNull().default({}),
  actingUserId: uuid("acting_user_id").notNull().references(() => users.id),
  enabled: boolean("enabled").notNull().default(true),
  lastEventAt: timestamp("last_event_at"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ indexes: [uniqueIndex("integration_connections_tenant_provider_key").on(t.tenantId, t.provider)] }));

export const integrationEvents = pgTable("integration_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  connectionId: uuid("connection_id").notNull().references(() => integrationConnections.id, { onDelete: "cascade" }),
  eventId: text("event_id").notNull(),
  eventType: text("event_type").notNull(),
  documentCode: text("document_code"),
  status: text("status", { enum: ["processing", "archived", "duplicate", "revoked", "ignored", "failed"] }).notNull(),
  identifier: text("identifier"),
  error: text("error"),
  attempts: integer("attempts").notNull().default(1),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ indexes: [uniqueIndex("integration_events_connection_event_key").on(t.connectionId, t.eventId)] }));

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  userId: uuid("user_id").references(() => users.id),
  action: text("action").notNull(),
  resource: text("resource").notNull(),
  resourceId: text("resource_id"),
  metadata: text("metadata"),
  ip: text("ip"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("audit_tenant_idx").on(t.tenantId),
  index("audit_created_idx").on(t.createdAt),
] }) );

export const classifierFeedback = pgTable("classifier_feedback", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  documentId: uuid("document_id").references(() => documents.id),
  suggestedCategoryId: text("suggested_category_id").notNull(),
  chosenCategoryId: text("chosen_category_id").notNull(),
  accepted: boolean("accepted").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("classifier_feedback_tenant_idx").on(t.tenantId),
  index("classifier_feedback_document_idx").on(t.documentId),
] }) );

export const devices = pgTable("devices", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  sectorId: uuid("sector_id").references(() => sectors.id),
  registeredByUserId: uuid("registered_by_user_id").references(() => users.id),
  name: text("name").notNull(),
  status: text("status", { enum: ["active", "inactive"] }).notNull().default("active"),
  /** "desktop" (app instalada) ou "web" (um navegador + utilizador; 0046). */
  kind: text("kind", { enum: ["desktop", "web"] }).notNull().default("desktop"),
  /** Web: id aleatório guardado no navegador. */
  clientId: text("client_id"),
  /** Web: navegador e sistema, para a lista de dispositivos ("Chrome · Windows"). */
  userAgent: text("user_agent"),
  /** Web: tokens desta sessão emitidos antes deste instante já não valem (desativar = terminar sessão). */
  tokensValidAfter: timestamp("tokens_valid_after").notNull().default(new Date(0)),
  lastSeenAt: timestamp("last_seen_at"),
  deactivatedAt: timestamp("deactivated_at"),
  deactivatedBy: uuid("deactivated_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("devices_tenant_idx").on(t.tenantId),
  index("devices_sector_idx").on(t.sectorId),
  index("devices_status_idx").on(t.status),
] }) );

export const identifierLeases = pgTable("identifier_leases", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  categoryId: text("category_id").notNull().references(() => categories.id),
  sectorId: uuid("sector_id").notNull().references(() => sectors.id),
  deviceId: uuid("device_id").notNull().references(() => devices.id),
  startSeq: integer("start_seq").notNull(),
  endSeq: integer("end_seq").notNull(),
  usedUpTo: integer("used_up_to"),
  status: text("status", { enum: ["active", "released", "force_released"] }).notNull().default("active"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  releasedAt: timestamp("released_at"),
}, (t) => ({ indexes: [
  index("leases_tenant_idx").on(t.tenantId),
  index("leases_tenant_category_idx").on(t.tenantId, t.categoryId),
  index("leases_device_idx").on(t.deviceId),
  index("leases_status_idx").on(t.status),
  uniqueIndex("leases_device_cat_active_idx").on(t.tenantId, t.categoryId, t.deviceId).where(sql`status = 'active'`),
] }) );

export const identifierReleasePool = pgTable("identifier_release_pool", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  categoryId: text("category_id").notNull().references(() => categories.id),
  sectorId: uuid("sector_id").notNull().references(() => sectors.id),
  rangeStart: integer("range_start").notNull(),
  rangeEnd: integer("range_end").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("pool_tenant_idx").on(t.tenantId),
  index("pool_tenant_category_idx").on(t.tenantId, t.categoryId),
] }) );

/** Primeiro aviso de validade por categoria, na organização (0048). */
export const expiryRules = pgTable("expiry_rules", {
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  categoryId: text("category_id").notNull().references(() => categories.id),
  firstNoticeDays: smallint("first_notice_days").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ pk: primaryKey({ columns: [t.tenantId, t.categoryId] }) }));

export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  type: text("type").notNull(),
  payload: text("payload").notNull(),
  isRead: boolean("is_read").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ indexes: [
  index("notifications_user_idx").on(t.userId),
  index("notifications_read_idx").on(t.isRead),
] }) );

export const organizationRelations = relations(organizations, ({ one, many }) => ({
  plan: one(plans, { fields: [organizations.planId], references: [plans.id] }),
  sectors: many(sectors),
  users: many(users),
  identifiers: many(identifiers),
  documents: many(documents),
  approvals: many(approvals),
  auditLogs: many(auditLogs),
  devices: many(devices),
  identifierLeases: many(identifierLeases),
  identifierReleasePool: many(identifierReleasePool),
}));

export const sectorRelations = relations(sectors, ({ one, many }) => ({
  organization: one(organizations, { fields: [sectors.tenantId], references: [organizations.id] }),
  supervisor: one(users, { fields: [sectors.supervisorId], references: [users.id] }),
  members: many(users),
  identifiers: many(identifiers),
}));

export const userRelations = relations(users, ({ one, many }) => ({
  organization: one(organizations, { fields: [users.tenantId], references: [organizations.id] }),
  sector: one(sectors, { fields: [users.sectorId], references: [sectors.id] }),
  userRoles: many(userRoles),
  createdIdentifiers: many(identifiers, { relationName: "createdByIdentifiers" }),
  uploadedDocuments: many(documents),
  sharedDocuments: many(documentShares, { relationName: "sharedByShares" }),
  approvals: many(approvals),
  auditLogs: many(auditLogs),
  passwordResetTokens: many(passwordResetTokens),
}));

export const passwordResetTokenRelations = relations(passwordResetTokens, ({ one }) => ({
  user: one(users, { fields: [passwordResetTokens.userId], references: [users.id] }),
}));

export const auditLogRelations = relations(auditLogs, ({ one }) => ({
  user: one(users, { fields: [auditLogs.userId], references: [users.id] }),
}));

export const roleRelations = relations(roles, ({ one, many }) => ({
  organization: one(organizations, { fields: [roles.tenantId], references: [organizations.id] }),
  permissions: many(rolePermissions),
  userRoles: many(userRoles),
}));

export const rolePermissionRelations = relations(rolePermissions, ({ one }) => ({
  role: one(roles, { fields: [rolePermissions.roleId], references: [roles.id] }),
}));

export const userRoleRelations = relations(userRoles, ({ one }) => ({
  user: one(users, { fields: [userRoles.userId], references: [users.id] }),
  role: one(roles, { fields: [userRoles.roleId], references: [roles.id] }),
  sector: one(sectors, { fields: [userRoles.sectorId], references: [sectors.id] }),
}));

export const identifierRelations = relations(identifiers, ({ one, many }) => ({
  organization: one(organizations, { fields: [identifiers.tenantId], references: [organizations.id] }),
  sector: one(sectors, { fields: [identifiers.sectorId], references: [sectors.id] }),
  category: one(categories, { fields: [identifiers.categoryId], references: [categories.id] }),
  createdByUser: one(users, { fields: [identifiers.createdBy], references: [users.id], relationName: "createdByIdentifiers" }),
  documents: many(documents),
}));

export const documentRelations = relations(documents, ({ one, many }) => ({
  organization: one(organizations, { fields: [documents.tenantId], references: [organizations.id] }),
  identifier: one(identifiers, { fields: [documents.identifierId], references: [identifiers.id] }),
  uploader: one(users, { fields: [documents.uploadedBy], references: [users.id] }),
  versions: many(documentVersions),
  shares: many(documentShares),
  approvals: many(approvals),
}));

export const documentVersionRelations = relations(documentVersions, ({ one }) => ({
  organization: one(organizations, { fields: [documentVersions.tenantId], references: [organizations.id] }),
  document: one(documents, { fields: [documentVersions.documentId], references: [documents.id] }),
  uploader: one(users, { fields: [documentVersions.uploadedBy], references: [users.id] }),
}));

export const documentAccessRequestRelations = relations(documentAccessRequests, ({ one }) => ({
  tenant: one(organizations, { fields: [documentAccessRequests.tenantId], references: [organizations.id] }),
  document: one(documents, { fields: [documentAccessRequests.documentId], references: [documents.id] }),
  requester: one(users, { fields: [documentAccessRequests.requesterId], references: [users.id] }),
  resolver: one(users, { fields: [documentAccessRequests.resolvedBy], references: [users.id] }),
}));

export const documentShareRelations = relations(documentShares, ({ one }) => ({
  document: one(documents, { fields: [documentShares.documentId], references: [documents.id] }),
  sharer: one(users, { fields: [documentShares.sharedBy], references: [users.id], relationName: "sharedByShares" }),
  sector: one(sectors, { fields: [documentShares.sharedWithSectorId], references: [sectors.id] }),
  user: one(users, { fields: [documentShares.sharedWithUserId], references: [users.id] }),
  sourceRequest: one(documentAccessRequests, { fields: [documentShares.sourceRequestId], references: [documentAccessRequests.id] }),
}));

export const signatureRequestRelations = relations(signatureRequests, ({ one, many }) => ({
  organization: one(organizations, { fields: [signatureRequests.tenantId], references: [organizations.id] }),
  document: one(documents, { fields: [signatureRequests.documentId], references: [documents.id] }),
  creator: one(users, { fields: [signatureRequests.createdBy], references: [users.id] }),
  signers: many(signatureSigners),
}));

export const signatureSignerRelations = relations(signatureSigners, ({ one }) => ({
  request: one(signatureRequests, { fields: [signatureSigners.requestId], references: [signatureRequests.id] }),
  user: one(users, { fields: [signatureSigners.userId], references: [users.id] }),
}));

export const approvalRelations = relations(approvals, ({ one }) => ({
  organization: one(organizations, { fields: [approvals.tenantId], references: [organizations.id] }),
  document: one(documents, { fields: [approvals.documentId], references: [documents.id] }),
  share: one(documentShares, { fields: [approvals.shareId], references: [documentShares.id] }),
  sector: one(sectors, { fields: [approvals.sectorId], references: [sectors.id] }),
  supervisor: one(users, { fields: [approvals.supervisorId], references: [users.id] }),
}));

export const deviceRelations = relations(devices, ({ one }) => ({
  organization: one(organizations, { fields: [devices.tenantId], references: [organizations.id] }),
  sector: one(sectors, { fields: [devices.sectorId], references: [sectors.id] }),
  registeredBy: one(users, { fields: [devices.registeredByUserId], references: [users.id], relationName: "registeredDevices" }),
  deactivator: one(users, { fields: [devices.deactivatedBy], references: [users.id], relationName: "deactivatedDevices" }),
}));

export const identifierLeaseRelations = relations(identifierLeases, ({ one }) => ({
  organization: one(organizations, { fields: [identifierLeases.tenantId], references: [organizations.id] }),
  category: one(categories, { fields: [identifierLeases.categoryId], references: [categories.id] }),
  sector: one(sectors, { fields: [identifierLeases.sectorId], references: [sectors.id] }),
  device: one(devices, { fields: [identifierLeases.deviceId], references: [devices.id] }),
}));

export const identifierReleasePoolRelations = relations(identifierReleasePool, ({ one }) => ({
  organization: one(organizations, { fields: [identifierReleasePool.tenantId], references: [organizations.id] }),
  category: one(categories, { fields: [identifierReleasePool.categoryId], references: [categories.id] }),
  sector: one(sectors, { fields: [identifierReleasePool.sectorId], references: [sectors.id] }),
}));
/* ── Notificações por e-mail (migração 0025) ── */

export const tenantEmailSettings = pgTable("tenant_email_settings", {
  tenantId: uuid("tenant_id").primaryKey().references(() => organizations.id),
  provider: text("provider", { enum: ["smtp", "resend", "sendgrid"] }).notNull(),
  fromEmail: text("from_email").notNull(),
  fromName: text("from_name"),
  replyTo: text("reply_to"),
  smtpHost: text("smtp_host"),
  smtpPort: integer("smtp_port"),
  smtpSecurity: text("smtp_security", { enum: ["ssl", "starttls", "none"] }),
  smtpUser: text("smtp_user"),
  /** Password SMTP ou chave de API, encriptada (ver lib/secret-box.ts). Nunca devolver na API. */
  secretEncrypted: text("secret_encrypted"),
  /** Marca nos e-mails (0066): logótipo público, cor #RRGGBB e nota curta do rodapé. */
  logoUrl: text("logo_url"),
  accentColor: text("accent_color"),
  footerNote: text("footer_note"),
  enabled: boolean("enabled").notNull().default(true),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  lastTestAt: timestamp("last_test_at", { withTimezone: true }),
  lastTestError: text("last_test_error"),
  updatedBy: uuid("updated_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const EMAIL_EVENT_TYPES = [
  "document_approved", "document_shared", "test",
  // Acções que pedem atenção (0031): ver services/email/tenant-email.service.ts.
  "approval_requested", "access_requested", "document_rejected",
  "password_changed", "role_granted", "device_registered", "identifier_cancelled",
  "license_alert", // 0032: licença a terminar / tolerância / só consulta (aos administradores)
  "document_expiring", // 0041: documento a expirar (30 dias, 7 dias, expirado)
  // 0061: assinatura electrónica por e-mail (pedido, conclusão e recusa).
  "signature_requested", "signature_completed", "signature_declined",
  "delivery_alert", // 0068: taxa de falhas de entrega alta (aos administradores)
  "daily_digest", // 0064: resumo diário do que cada pessoa tem por fazer
  "report_ready", // 0069: relatório mensal/semanal em PDF aos administradores
  "document_commented", // 0071: novo comentário num documento (por app ou por e-mail)
] as const;
export type EmailEventType = (typeof EMAIL_EVENT_TYPES)[number];
// delivered/bounced/complained (0062): estado real de entrega, vindo do webhook do fornecedor.
export type EmailStatus = "queued" | "sending" | "sent" | "failed" | "skipped" | "delivered" | "bounced" | "complained";

/** Histórico de envios e fila de saída (outbox) de e-mails. */
/** Fila de saída do WhatsApp (migração 0043; services/whatsapp/). */
export const whatsappMessages = pgTable("whatsapp_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  userId: uuid("user_id").references(() => users.id),
  toPhone: text("to_phone").notNull(),
  eventType: text("event_type").notNull(),
  template: text("template").notNull(),
  params: jsonb("params").notNull().default([]),
  status: text("status", { enum: ["queued", "sending", "sent", "delivered", "read", "failed", "skipped"] }).notNull().default("queued"),
  waMessageId: text("wa_message_id"),
  dedupeKey: text("dedupe_key"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(5),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastError: text("last_error"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const emailLogs = pgTable("email_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  eventType: text("event_type", { enum: EMAIL_EVENT_TYPES }).notNull(),
  recipientEmail: text("recipient_email").notNull(),
  recipientUserId: uuid("recipient_user_id").references(() => users.id),
  documentId: uuid("document_id").references(() => documents.id),
  subject: text("subject").notNull(),
  templateData: jsonb("template_data").notNull().default({}),
  status: text("status", { enum: ["queued", "sending", "sent", "failed", "skipped", "delivered", "bounced", "complained"] }).notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(5),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  provider: text("provider"),
  sender: text("sender"),
  messageId: text("message_id"),
  lastError: text("last_error"),
  dedupeKey: text("dedupe_key"),
  language: text("language").notNull().default("pt"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
}, (t) => ({ indexes: [
  index("email_logs_tenant_created_idx").on(t.tenantId, t.createdAt),
] }) );

/** Lista de bloqueio de e-mails (0063): devolvidos, spam ou bloqueio manual. */
export const emailSuppressions = pgTable("email_suppressions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  reason: text("reason", { enum: ["bounced", "complained", "manual"] }).notNull(),
  detail: text("detail"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [
  uniqueIndex("email_suppressions_email_uidx").on(t.tenantId, sql`lower(${t.email})`),
  index("email_suppressions_tenant_idx").on(t.tenantId, t.createdAt),
] }) );

/* ───────── Monitorização própria (migração 0034; só a plataforma: app.platform_admin) ───────── */

/** Medição do /health feita pelo watchdog a cada minuto. */
export const serviceProbes = pgTable("service_probes", {
  ts: timestamp("ts", { withTimezone: true }).primaryKey(),
  ok: boolean("ok").notNull(),
  ms: integer("ms").notNull(),
});

/** Resumo por dia (migração 0044) para a página pública de estado: 90 dias. */
export const serviceDaily = pgTable("service_daily", {
  day: date("day", { mode: "string" }).primaryKey(),
  probes: integer("probes").notNull(),
  ok: integer("ok").notNull(),
  downMinutes: integer("down_minutes").notNull().default(0),
  incidents: integer("incidents").notNull().default(0),
  maintenanceMinutes: integer("maintenance_minutes").notNull().default(0),
  p50Ms: integer("p50_ms"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Verificações públicas de QR falhadas, por dia e motivo (migração 0045, semana 5). */
export const qrVerifyFailures = pgTable("qr_verify_failures", {
  day: date("day", { mode: "string" }).notNull(),
  reason: text("reason", { enum: ["malformed", "bad_signature", "unknown_key", "not_registered", "identifier_mismatch"] }).notNull(),
  count: integer("count").notNull().default(0),
}, (t) => ({ pk: primaryKey({ columns: [t.day, t.reason] }) }));

/** Passagens em baixo/em cima, reinícios, arranques da API e alertas enviados. */
export const serviceEvents = pgTable("service_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull(),
  kind: text("kind", { enum: ["down", "up", "restart", "start", "alert", "action"] }).notNull(),
  reason: text("reason"),
  durationS: integer("duration_s"),
  maintenance: boolean("maintenance").notNull().default(false),
}, (t) => ({ indexes: [
  uniqueIndex("service_events_ts_kind_key").on(t.ts, t.kind),
  index("service_events_ts_idx").on(t.ts),
] }) );

/** Métricas da API por minuto. */
export const serviceMetrics = pgTable("service_metrics", {
  ts: timestamp("ts", { withTimezone: true }).primaryKey(),
  uptimeS: integer("uptime_s").notNull(),
  rssMb: integer("rss_mb").notNull(),
  heapMb: integer("heap_mb").notNull(),
  cpuPct: real("cpu_pct").notNull(),
  requests: integer("requests").notNull(),
  errors5xx: integer("errors_5xx").notNull(),
  logErrors: integer("log_errors").notNull(),
  queueWaiting: integer("queue_waiting"),
  errorRoutes: jsonb("error_routes").notNull().default({}),
});

/* ───────── QR de autenticidade (migração 0037): chaves públicas da plataforma, sem tenant ───────── */
export const signingKeys = pgTable("signing_keys", {
  kid: text("kid").primaryKey(),
  alg: text("alg", { enum: ["ES256"] }).notNull().default("ES256"),
  publicJwk: jsonb("public_jwk").notNull(),
  notBefore: timestamp("not_before", { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  compromisedAt: timestamp("compromised_at", { withTimezone: true }),
  compromisedNote: text("compromised_note"),
});

/** Cada QR emitido (migração 0038). Um reemitido não apaga o anterior: pode já estar impresso. */
export const identifierQrIssues = pgTable("identifier_qr_issues", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  identifierId: uuid("identifier_id").notNull().references(() => identifiers.id),
  payload: text("payload").notNull(),
  sigSha256: text("sig_sha256").notNull().unique(),
  kid: text("kid").notNull().references(() => signingKeys.kid),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  issuedBy: uuid("issued_by").references(() => users.id),
  replacedAt: timestamp("replaced_at", { withTimezone: true }),
}, (t) => ({ indexes: [
  index("identifier_qr_issues_identifier_idx").on(t.identifierId, t.issuedAt),
] }) );

/** Verificações públicas por documento e por dia, sem IP (migração 0039). */
export const qrVerificationCounts = pgTable("qr_verification_counts", {
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id),
  identifierId: uuid("identifier_id").notNull().references(() => identifiers.id),
  day: date("day", { mode: "string" }).notNull(),
  count: integer("count").notNull().default(0),
}, (t) => ({ pk: primaryKey({ columns: [t.identifierId, t.day] }) }) );

/** Endereços de webhook (0058): a organização recebe POSTs assinados com HMAC. */
export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  description: text("description"),
  secret: text("secret").notNull(),
  secretPrefix: text("secret_prefix").notNull(),
  events: text("events").array().notNull().default(sql`'{}'::text[]`),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
}, (t) => ({ indexes: [index("webhook_endpoints_tenant_idx").on(t.tenantId)] }) );

/** Uma tentativa de entrega de um evento (0058). */
export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  endpointId: uuid("endpoint_id").notNull().references(() => webhookEndpoints.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status", { enum: ["pending", "delivered", "failed"] }).notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  responseStatus: integer("response_status"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
}, (t) => ({ indexes: [index("webhook_deliveries_tenant_idx").on(t.tenantId, t.createdAt), index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt)] }) );

/** Histórico do assistente (0059): as perguntas e respostas de cada pessoa. */
export const assistantHistory = pgTable("assistant_history", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  answer: text("answer"),
  mode: text("mode", { enum: ["ai", "search"] }).notNull(),
  sources: jsonb("sources").$type<unknown[]>().notNull().default([]),
  cited: integer("cited").array().notNull().default(sql`'{}'::integer[]`),
  period: jsonb("period").$type<unknown>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ indexes: [index("assistant_history_user_idx").on(t.tenantId, t.userId, t.createdAt)] }) );
