-- 0058_webhooks.sql
-- Webhooks de saída (P1 nº 12 de docs/ANALISE_COMPETITIVA.md).
--
-- A organização cria endereços que recebem um POST quando algo acontece (documento novo,
-- assinatura concluída, fluxo aprovado…). Cada entrega leva um HMAC-SHA256 do corpo e é
-- repetida com espera crescente até 5 tentativas.
CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  url text NOT NULL,
  description text,
  -- O segredo é preciso para assinar: fica como está (a app mostra-o uma vez).
  secret text NOT NULL,
  secret_prefix text NOT NULL,
  -- Vazio = todos os eventos.
  events text[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  last_failure_at timestamptz
);
CREATE INDEX IF NOT EXISTS webhook_endpoints_tenant_idx ON webhook_endpoints (tenant_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  endpoint_id uuid NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  response_status integer,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_tenant_idx ON webhook_deliveries (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx ON webhook_deliveries (status, next_attempt_at);
--> statement-breakpoint

ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_webhook_endpoints ON webhook_endpoints;
CREATE POLICY tenant_isolation_webhook_endpoints ON webhook_endpoints
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_webhook_deliveries ON webhook_deliveries;
CREATE POLICY tenant_isolation_webhook_deliveries ON webhook_deliveries
  FOR ALL USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);
--> statement-breakpoint

-- O envio corre fora de qualquer tenant: vê as entregas em atraso (só o id da organização), o
-- endereço e o segredo. O GUC é ligado só pela ligação workerClient (apps/api/src/db/index.ts).
DROP POLICY IF EXISTS webhook_worker ON webhook_deliveries;
CREATE POLICY webhook_worker ON webhook_deliveries
  FOR SELECT USING (current_setting('app.webhook_worker', true) = 'on');
--> statement-breakpoint

DROP POLICY IF EXISTS webhook_endpoint_worker ON webhook_endpoints;
CREATE POLICY webhook_endpoint_worker ON webhook_endpoints
  FOR SELECT USING (current_setting('app.webhook_worker', true) = 'on');
