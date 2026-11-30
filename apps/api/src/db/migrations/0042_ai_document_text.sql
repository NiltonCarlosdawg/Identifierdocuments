-- Assistente de IA nos campos do documento: o texto dos documentos só é enviado ao fornecedor
-- de IA (Groq, EUA) se um administrador o permitir para a organização. Desligado por omissão.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS ai_document_text boolean NOT NULL DEFAULT false;
