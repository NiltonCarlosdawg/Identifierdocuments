-- Texto completo de cada versão (extraído pela API ou lido por OCR no desktop) e pesquisa.
--   text_source: 'extracted' (PDF com texto, DOCX, TXT), 'ocr' (desktop), 'none' (digitalizado
--   à espera de OCR). NULL = enviado antes desta migração (o arranque da API preenche).
--   ocr_claimed_at: um computador está a ler este ficheiro (reserva de 15 minutos), para dois
--   computadores não fazerem o OCR do mesmo documento.
--   content_tsv: palavras em minúsculas e sem acentos (translate é IMMUTABLE; o unaccent não
--   está instalado no PostgreSQL do cPanel).
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS content_text text;
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS text_source text;
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS ocr_claimed_at timestamptz;
ALTER TABLE document_versions DROP CONSTRAINT IF EXISTS document_versions_text_source_chk;
ALTER TABLE document_versions ADD CONSTRAINT document_versions_text_source_chk
  CHECK (text_source IS NULL OR text_source IN ('extracted', 'ocr', 'none'));
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS content_tsv tsvector GENERATED ALWAYS AS (
  to_tsvector('simple', translate(lower(coalesce(content_text, '')),
    'áàâãäåéèêëíìîïóòôõöúùûüçñ', 'aaaaaaeeeeiiiiooooouuuucn'))
) STORED;
CREATE INDEX IF NOT EXISTS document_versions_content_tsv_idx ON document_versions USING gin (content_tsv);
CREATE INDEX IF NOT EXISTS document_versions_ocr_pending_idx ON document_versions (tenant_id)
  WHERE text_source = 'none' AND is_current;
