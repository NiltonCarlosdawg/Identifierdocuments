import { integrationsApiModule, integrationKeysModule, integrationHooksModule, integrationSuaFaturaModule, integrationImportModule } from "./modules/integrations.module";
import Elysia from "elysia";
import { swagger } from "@elysiajs/swagger";
import { cors } from "@elysiajs/cors";
import { node } from "@elysiajs/node";
import { authMiddleware } from "./middleware/auth";
import { tenantMiddleware } from "./middleware/tenant";
import { licenseGuard } from "./middleware/licenseGuard";
import { authModule } from "./modules/auth.module";
import { tenantsModule } from "./modules/tenants.module";
import { sectorsModule } from "./modules/sectors.module";
import { usersModule } from "./modules/users.module";
import { rolesModule } from "./modules/roles.module";
import { categoriesModule } from "./modules/categories.module";
import { identifiersModule } from "./modules/identifiers.module";
import { documentsModule } from "./modules/documents.module";
import { signaturesModule } from "./modules/signatures.module";
import { retentionModule } from "./modules/retention.module";
import { emailCaptureModule, emailCaptureWebhookModule } from "./modules/email-capture.module";
import { emailReplyWebhookModule } from "./modules/email-reply.module";
import { workflowsModule } from "./modules/workflows.module";
import { webhooksModule } from "./modules/webhooks.module";
import { reportsModule } from "./modules/reports.module";
import { assistantModule } from "./modules/assistant.module";
import { whatsappMeModule, whatsappWebhookModule } from "./modules/whatsapp.module";
import { startWhatsAppWorker } from "./jobs/whatsapp-worker";
import { providerModule } from "./modules/provider.module";
import { plansModule } from "./modules/plans.module";
import { subscriptionsModule } from "./modules/subscriptions.module";
import { paymentsModule } from "./modules/payments.module";

import { approvalsModule } from "./modules/approvals.module";
import { auditModule } from "./modules/audit.module";
import { statsModule } from "./modules/stats.module";
import { dashboardModule } from "./modules/dashboard.module";
import { searchModule } from "./modules/search.module";
import { devicesModule } from "./modules/devices.module";
import { classifierModule } from "./modules/classifier.module";
import { notificationSSEModule } from "./services/notification.service";
import { logger } from "./lib/logger";
import { startWorkers } from "./jobs/workers";
import { startEmailWorker } from "./jobs/email-worker";
import { emailModule, emailLinksModule } from "./modules/email.module";
import { emailProviderEventsModule } from "./modules/email-provider-events.module";
import { platformModule } from "./modules/platform.module";
import { getClientIp } from "./lib/ip";
import { countRequest } from "./lib/metrics";
import { startMonitoring } from "./services/monitoring.service";
import { publicModule } from "./modules/public.module";
import { currentSigningKey, registerSigningKey } from "./services/qr.service";
import { backfillVersionHashes } from "./services/qr-verify.service";
import { backfillVersionText } from "./services/document-text.service";
import { ALLOWED_ORIGINS } from "./lib/cors";
import { checkDatabaseRoleEnforcesRls } from "./db/role-check";

const requestTimings = new WeakMap<Request, number>();
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === "production";
const enableSwagger = process.env.ENABLE_SWAGGER === "true" || !isProduction;

if (isProduction) {
  if (enableSwagger) logger.warn("[SEGURANÇA] ENABLE_SWAGGER=true em produção: a documentação da API fica pública em /docs.");
  if (process.env.ALLOW_PUBLIC_ONBOARDING === "true") {
    logger.warn("[SEGURANÇA] ALLOW_PUBLIC_ONBOARDING=true em produção: qualquer pessoa pode criar organizações.");
  }
}

// Bun (dev/testes) mantém o adapter nativo; Node usa o adapter oficial —
// o cPanel LGI/LVE limita processos/threads e o Bun não arranca em produção.
const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";

const app = new (Elysia as any)(isBun ? {} : { adapter: node() })
  .use(cors({
    origin: ALLOWED_ORIGINS,
    credentials: true,
  }));

if (enableSwagger) {
  app.use(swagger({
    documentation: {
      info: {
        title: "Verano Labs — DocID API",
        version: "1.0.0",
        description: "API multi-tenant de gestão de documentos empresariais com autenticação JWT, RBAC e RLS.",
        contact: { name: "Verano Labs", email: "geralverano@verano.sbs" },
      },
      tags: [
        { name: "Autenticação", description: "Login, perfil, alterar password" },
        { name: "Organizações", description: "Gestão de tenants" },
        { name: "Sectores", description: "Gestão de sectores" },
        { name: "Utilizadores", description: "Gestão de utilizadores" },
        { name: "Roles", description: "Roles e permissões" },
        { name: "Categorias", description: "Categorias de documentos" },
        { name: "Identificadores", description: "Geração e consulta de IDs" },
        { name: "Documentos", description: "Upload e download" },
        { name: "Partilha", description: "Partilha entre sectores" },
        { name: "Aprovações", description: "Workflow de aprovação" },
        { name: "Auditoria", description: "Log de operações" },
        { name: "Estatísticas", description: "Métricas" },
        { name: "Notificações", description: "SSE em tempo real" },
        { name: "Classificador", description: "Classificação por IA (Groq)" },
        { name: "E-mail", description: "Notificações por e-mail por organização" },
        { name: "Plataforma", description: "Gestão de licenças (token da plataforma)" },
      ],
      servers: [{ url: `http://localhost:${PORT}`, description: "Desenvolvimento" }],
    },
    path: "/docs",
  }));
}

app
  .use(authMiddleware)
  .use(tenantMiddleware)
  .use(licenseGuard)
  .derive(({ request }: { request: Request }) => ({ clientIp: getClientIp(request) }))
  .onRequest(({ request }) => {
    requestTimings.set(request, performance.now());
  })
  .onAfterHandle((ctx: any) => {
    const { request, set } = ctx;
    const start = requestTimings.get(request);
    const url = new URL(request.url);
    logger.info({
      method: request.method,
      path: url.pathname,
      status: set.status,
      durationMs: start ? Math.round(performance.now() - start) : undefined,
    });
    countRequest(request.method, url.pathname, set.status);
    requestTimings.delete(request);
  })
  .get("/", () => ({
    name: "Verano Labs — DocID API",
    version: "2.0.0",
    status: "online",
    docs: enableSwagger ? "/docs" : undefined,
  }), { detail: { summary: "Health check", tags: ["Sistema"] } })
  .get("/health", () => ({
    status: "healthy",
    version: "2.0.0",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  }), { detail: { summary: "Health check detalhado", tags: ["Sistema"] } })

  .use(emailLinksModule) // público (link assinado): antes dos módulos autenticados
  .use(publicModule) // chaves dos QR de autenticidade, sem autenticação
  .use(emailCaptureWebhookModule) // o fornecedor de e-mail entrega em JSON, com segredo próprio
  .use(emailReplyWebhookModule) // respostas por e-mail criam comentários
  .use(emailProviderEventsModule) // avisos de entrega (delivered/bounced) do Resend e do SendGrid
  .use(authModule)
  .use(tenantsModule)
  .use(sectorsModule)
  .use(usersModule)
  .use(rolesModule)
  .use(categoriesModule)
  .use(identifiersModule)
  .use(documentsModule)
  .use(signaturesModule)
  .use(retentionModule)
  .use(emailCaptureModule)
  .use(workflowsModule)
  .use(webhooksModule)
  .use(reportsModule)
  .use(assistantModule)
  .use(whatsappMeModule)
  .use(whatsappWebhookModule)
  .use(providerModule)
  .use(plansModule)
  .use(subscriptionsModule)
  .use(paymentsModule)

  .use(approvalsModule)
  .use(auditModule)
  .use(statsModule)
  .use(dashboardModule)
  .use(searchModule)
  .use(integrationsApiModule)
  .use(integrationKeysModule)
  .use(integrationHooksModule)
  .use(integrationSuaFaturaModule)
  .use(integrationImportModule)
  .use(devicesModule)
  .use(classifierModule)
  .use(emailModule)
  .use(platformModule)
  .use(notificationSSEModule)
  .onError((ctx: any) => {
    const { code, error, set, request } = ctx;
    if (code === "NOT_FOUND") {
      set.status = 404;
      return { error: { code: "NOT_FOUND", message: "Rota não encontrada." } };
    }
    if (code === "VALIDATION") {
      set.status = 422;
      return { error: { code: "VALIDATION_ERROR", message: "Dados inválidos." } };
    }
    const start = requestTimings.get(request);
    const url = new URL(request.url);
    logger.error({
      code,
      method: request.method,
      path: url.pathname,
      status: set.status,
      durationMs: start ? Math.round(performance.now() - start) : undefined,
      err: error,
    });
    countRequest(request.method, url.pathname, 500);
    requestTimings.delete(request);
    set.status = 500;
    return { error: { code: "INTERNAL_ERROR", message: "Erro interno do servidor." } };
  })
  // O proxy do cPanel/LiteSpeed faz proxy para 127.0.0.1:3000 — não expõe a porta na rede.
  .listen({ port: PORT, hostname: "127.0.0.1" });

logger.info(`DocID API arrancou em http://localhost:${PORT}`);

void startWorkers().catch((err) => {
  logger.warn({ err }, "[BULLMQ] Falha ao arrancar workers");
});

// Fila de e-mails em PostgreSQL: não depende do Redis.
startEmailWorker();
startWhatsAppWorker();

// Monitorização própria: métricas por minuto e importação dos registos do watchdog.
startMonitoring();

// QR de autenticidade: publica a chave de assinatura actual (scripts/qr-keygen.mjs).
try {
  const qrKey = currentSigningKey();
  if (qrKey) {
    void registerSigningKey(qrKey)
      .then(() => logger.info({ kid: qrKey.kid }, "[QR] chave de assinatura publicada"))
      .catch((err) => logger.error({ err }, "[QR] falha a publicar a chave de assinatura"));
  } else {
    logger.info("[QR] sem chave de assinatura (QR_SIGNING_KEY_FILE): QR de autenticidade desligado");
  }
} catch (err) {
  logger.error({ err }, "[QR] não consegui ler a chave de assinatura (palavra-passe errada?): QR desligado");
}

// SHA-256 dos ficheiros enviados antes da migração 0039 (verificação pública de ficheiros).
if (process.env.NODE_ENV !== "test") {
  void backfillVersionHashes()
    .then((n) => { if (n) logger.info({ n }, "[QR] SHA-256 calculado para ficheiros antigos"); })
    .catch((err) => logger.warn({ err }, "[QR] falha a calcular o SHA-256 dos ficheiros antigos"));
  // Texto completo dos ficheiros enviados antes da migração 0040 (pesquisa e OCR).
  void backfillVersionText()
    .then((n) => { if (n) logger.info({ n }, "[TEXTO] texto extraído de ficheiros antigos"); })
    .catch((err) => logger.warn({ err }, "[TEXTO] falha a extrair o texto dos ficheiros antigos"));
}

void checkDatabaseRoleEnforcesRls().catch((err) => {
  logger.error({ err }, "[SEGURANÇA] Verificação do papel da BD falhou");
  if (process.env.REQUIRE_RLS_ROLE === "true") process.exit(1);
});

export type App = typeof app;
