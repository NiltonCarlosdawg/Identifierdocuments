-- 0060_backup_read_policy_all_tables.sql
-- As migrações 0053 a 0059 criaram tabelas com RLS (assinaturas, retenção, captura de e-mail,
-- WhatsApp, workflows, webhooks, histórico do assistente) sem a política backup_read da 0036.
-- O pg_dump das cópias volta a falhar nessas tabelas ("query would be affected by row-level
-- security policy"), por isso aqui a política é aplicada outra vez a todas as tabelas com RLS.
-- Regra para o futuro: uma migração que crie uma tabela com RLS tem de criar também a política
-- backup_read (o teste backup.test.ts falha sem ela).
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c
    WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND c.relrowsecurity
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS backup_read ON %I', t.relname);
    EXECUTE format(
      'CREATE POLICY backup_read ON %I FOR SELECT USING (current_setting(''app.backup'', true) = ''on'')',
      t.relname);
  END LOOP;
END $$;
