import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";

/**
 * Configurações → Organização (administradores): o assistente de IA pode ler o texto dos
 * documentos para sugerir os campos. Decisão de privacidade, desligada por omissão e auditada.
 */
export default function AiPrivacySettings() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Se a pessoa já mexeu no interruptor, a leitura inicial (mais lenta) não desfaz a escolha.
  const touched = useRef(false);
  useEffect(() => {
    api.get<{ data: { aiDocumentText?: boolean } }>("/tenants/me")
      .then(r => { if (!touched.current) setEnabled(!!r.data.aiDocumentText); })
      .catch(() => { if (!touched.current) setEnabled(false); });
  }, []);

  const toggle = async (on: boolean) => {
    const before = enabled;
    touched.current = true;
    setEnabled(on); setSaving(true); setError("");
    try {
      const r = await api.patch<{ data: { aiDocumentText: boolean } }>("/tenants/me", { aiDocumentText: on });
      setEnabled(!!r.data.aiDocumentText);
    } catch (err) {
      setEnabled(before);
      setError(mapError(err, "Não foi possível guardar."));
    } finally { setSaving(false); }
  };

  return (
    <div className="docid-panel space-y-3 p-6" data-testid="ai-privacy">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><Sparkles className="h-4 w-4" /> Assistente de IA</h3>
      <label className="flex items-start gap-3">
        <input type="checkbox" checked={!!enabled} disabled={enabled === null} onChange={e => toggle(e.target.checked)} className="mt-1" data-testid="ai-document-text" />
        <span className="text-sm text-docid-text">
          Permitir que o assistente leia o texto dos documentos para sugerir a outra parte, o NIF, o valor e a validade
          <span className="mt-1 block text-xs text-docid-muted">
            O texto do documento é enviado ao fornecedor de IA (Groq, nos Estados Unidos) só quando alguém carrega em
            "Sugerir". Os ficheiros não saem do DocID. Sem esta opção, as sugestões
            usam só regras automáticas, aqui no servidor. A alteração fica registada na auditoria.
          </span>
        </span>
      </label>
      {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}
    </div>
  );
}
