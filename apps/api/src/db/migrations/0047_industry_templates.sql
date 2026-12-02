-- 0047_industry_templates.sql
-- Plano 2027, Fase 2: modelos por setor de atividade. Cada setor traz categorias próprias, que só
-- aparecem às organizações desse setor (organizations.industries). As 42 categorias gerais ficam
-- com industry NULL e continuam visíveis a todas. Os departamentos sugeridos estão no código
-- (apps/api/src/lib/industries.ts). Lista a validar com quem conhece cada setor, como as categorias
-- fiscais. Compatível com o código anterior (colunas novas com valor por omissão).
ALTER TABLE categories ADD COLUMN IF NOT EXISTS industry text;
--> statement-breakpoint
ALTER TABLE categories DROP CONSTRAINT IF EXISTS categories_industry_check;
--> statement-breakpoint
ALTER TABLE categories ADD CONSTRAINT categories_industry_check
  CHECK (industry IS NULL OR industry IN ('construcao', 'saude', 'ensino', 'advocacia'));
--> statement-breakpoint
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS industries text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
INSERT INTO categories (id, prefix, name, "group", default_visibility, requires_sequential, industry) VALUES
  -- Construção
  ('AMD', 'AMD', 'Auto de Medição', 'Construção', 'public', false, 'construcao'),
  ('LOB', 'LOB', 'Licença de Obra / Alvará', 'Construção', 'public', false, 'construcao'),
  ('CEM', 'CEM', 'Contrato de Empreitada', 'Construção', 'public', false, 'construcao'),
  ('CSE', 'CSE', 'Contrato de Subempreitada', 'Construção', 'public', false, 'construcao'),
  ('DOB', 'DOB', 'Diário de Obra', 'Construção', 'public', false, 'construcao'),
  ('PSS', 'PSS', 'Plano de Segurança e Saúde', 'Construção', 'public', false, 'construcao'),
  ('OSV', 'OSV', 'Ordem de Serviço de Obra', 'Construção', 'public', false, 'construcao'),
  ('ENS', 'ENS', 'Relatório de Ensaio de Materiais', 'Construção', 'public', false, 'construcao'),
  ('ARP', 'ARP', 'Auto de Receção Provisória', 'Construção', 'public', false, 'construcao'),
  ('ARD', 'ARD', 'Auto de Receção Definitiva', 'Construção', 'public', false, 'construcao'),
  -- Saúde (dados clínicos: visíveis só no setor por omissão)
  ('PCL', 'PCL', 'Processo Clínico', 'Saúde', 'sector_only', false, 'saude'),
  ('CIN', 'CIN', 'Consentimento Informado', 'Saúde', 'sector_only', false, 'saude'),
  ('RCM', 'RCM', 'Receita Médica', 'Saúde', 'sector_only', false, 'saude'),
  ('REX', 'REX', 'Requisição de Exames', 'Saúde', 'sector_only', false, 'saude'),
  ('RLE', 'RLE', 'Resultado de Exame', 'Saúde', 'sector_only', false, 'saude'),
  ('ATM', 'ATM', 'Atestado Médico', 'Saúde', 'sector_only', false, 'saude'),
  ('ROP', 'ROP', 'Relatório Operatório', 'Saúde', 'sector_only', false, 'saude'),
  ('TRS', 'TRS', 'Termo de Responsabilidade da Seguradora', 'Saúde', 'public', false, 'saude'),
  ('LSA', 'LSA', 'Licença Sanitária', 'Saúde', 'public', false, 'saude'),
  ('ALS', 'ALS', 'Alvará da Unidade de Saúde', 'Saúde', 'public', false, 'saude'),
  -- Ensino (escolas e colégios)
  ('MAT', 'MAT', 'Ficha de Matrícula', 'Ensino', 'public', false, 'ensino'),
  ('PAL', 'PAL', 'Processo do Aluno', 'Ensino', 'sector_only', false, 'ensino'),
  ('PAU', 'PAU', 'Pauta de Avaliação', 'Ensino', 'public', false, 'ensino'),
  ('BOL', 'BOL', 'Boletim de Notas', 'Ensino', 'sector_only', false, 'ensino'),
  ('CHA', 'CHA', 'Certificado de Habilitações', 'Ensino', 'public', false, 'ensino'),
  ('DFR', 'DFR', 'Declaração de Frequência', 'Ensino', 'public', false, 'ensino'),
  ('TRA', 'TRA', 'Guia de Transferência de Aluno', 'Ensino', 'public', false, 'ensino'),
  ('CPE', 'CPE', 'Contrato de Prestação de Serviços Educativos', 'Ensino', 'public', false, 'ensino'),
  ('LFE', 'LFE', 'Licença de Funcionamento do Estabelecimento', 'Ensino', 'public', false, 'ensino'),
  -- Advocacia (peças processuais: visíveis só no setor por omissão)
  ('PJU', 'PJU', 'Processo Judicial', 'Advocacia', 'sector_only', false, 'advocacia'),
  ('PEI', 'PEI', 'Petição Inicial', 'Advocacia', 'sector_only', false, 'advocacia'),
  ('CTS', 'CTS', 'Contestação', 'Advocacia', 'sector_only', false, 'advocacia'),
  ('RQJ', 'RQJ', 'Requerimento Judicial', 'Advocacia', 'sector_only', false, 'advocacia'),
  ('SEN', 'SEN', 'Sentença / Acórdão', 'Advocacia', 'sector_only', false, 'advocacia'),
  ('NJU', 'NJU', 'Citação / Notificação Judicial', 'Advocacia', 'sector_only', false, 'advocacia'),
  ('PCJ', 'PCJ', 'Parecer Jurídico', 'Advocacia', 'sector_only', false, 'advocacia'),
  ('HON', 'HON', 'Contrato de Honorários', 'Advocacia', 'public', false, 'advocacia'),
  ('SUB', 'SUB', 'Substabelecimento', 'Advocacia', 'public', false, 'advocacia'),
  ('CRT', 'CRT', 'Certidão de Registo (Comercial / Predial)', 'Advocacia', 'public', false, 'advocacia')
ON CONFLICT (id) DO NOTHING;
