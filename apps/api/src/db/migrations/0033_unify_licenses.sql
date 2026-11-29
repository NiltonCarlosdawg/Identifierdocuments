-- 0033_unify_licenses.sql
-- Uma só fonte de verdade para a licença: os campos license_* de organizations (já usados
-- pelo modo só consulta, pelos triggers LIC01/LIC02, pelos avisos e pela API da plataforma).
-- O painel da provedora e a aprovação de pedidos escreviam na tabela licenses, que o
-- licenseGuard não lia: uma suspensão feita no painel não bloqueava nada (29/11/2026).
-- Copia para organizations o que está em licenses. A tabela licenses e os campos
-- subscription_* deixam de ser usados pela API; ficam para consulta e saem numa migração futura.

-- organizations tem FORCE RLS (aplica-se também ao dono): usar a policy de lookup.
SELECT set_config('app.auth_lookup', 'on', true);
--> statement-breakpoint
-- O trigger LIC02 só deixa mudar os campos de licença com este GUC.
SELECT set_config('app.license_admin', 'on', true);
--> statement-breakpoint
UPDATE organizations o SET
  license_status      = CASE WHEN l.status = 'suspended' THEN 'suspended' ELSE 'active' END,
  license_valid_until = l.valid_until,
  license_max_users   = l.max_users,
  plan_id             = COALESCE(l.plan_id, o.plan_id),
  license_updated_at  = now()
FROM licenses l
WHERE l.tenant_id = o.id
  AND (o.license_status IS DISTINCT FROM (CASE WHEN l.status = 'suspended' THEN 'suspended' ELSE 'active' END)
       OR o.license_valid_until IS DISTINCT FROM l.valid_until
       OR o.license_max_users IS DISTINCT FROM l.max_users
       OR o.plan_id IS DISTINCT FROM COALESCE(l.plan_id, o.plan_id));
--> statement-breakpoint
SELECT set_config('app.license_admin', 'off', true);
--> statement-breakpoint
SELECT set_config('app.auth_lookup', 'off', true);
