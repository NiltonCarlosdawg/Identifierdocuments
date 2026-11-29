-- 0036_backup_read_policy.sql
-- Cópias de segurança (scripts/backup.sh). O pg_dump do utilizador da API falhava em todas as
-- tabelas com FORCE ROW LEVEL SECURITY ("query would be affected by row-level security policy"),
-- por isso não havia nenhuma cópia válida da base de dados.
-- Política só de LEITURA, activa apenas com o GUC app.backup = 'on', no mesmo padrão de
-- app.platform_admin / app.auth_lookup. A API nunca liga este GUC; só o script de cópia o faz
-- (PGOPTIONS="-c app.backup=on" + pg_dump --enable-row-security).
-- Uma tabela nova com RLS tem de ganhar esta política: o teste backup-policy.test.ts falha sem ela.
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
