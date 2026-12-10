-- 0065_email_delivery_function.sql
-- O aviso do fornecedor chega sem sessão, por isso não há tenant para abrir o RLS.
-- Esta função (SECURITY DEFINER, como email_outbox_claim) faz só a actualização do estado,
-- por id de mensagem e fornecedor, e devolve o tenant de cada linha para a lista de bloqueio.
-- Assim a API não precisa de um pool com leitura de email_logs de todos os tenants.
CREATE INDEX IF NOT EXISTS email_logs_message_id_idx ON email_logs (message_id) WHERE message_id IS NOT NULL;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION email_delivery_event(
  p_message_id text,
  p_base_message_id text,
  p_provider text,
  p_status text,
  p_error text,
  p_at timestamptz
)
RETURNS TABLE(id uuid, tenant_id uuid, recipient_email text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE email_logs
     SET status = p_status,
         last_error = p_error,
         updated_at = coalesce(p_at, now())
   WHERE (message_id = p_message_id OR (p_base_message_id <> '' AND message_id = p_base_message_id))
     AND split_part(provider, ':', 2) = p_provider
     AND p_status IN ('delivered', 'bounced', 'complained')
     AND status IN ('sent', 'delivered', 'bounced', 'complained')
     AND (p_status <> 'delivered' OR status NOT IN ('bounced', 'complained'))
  RETURNING id, tenant_id, recipient_email
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION email_delivery_event(text, text, text, text, text, timestamptz) FROM PUBLIC;
