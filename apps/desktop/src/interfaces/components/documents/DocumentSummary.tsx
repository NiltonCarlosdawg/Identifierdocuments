import { useEffect, useState } from "react";
import { Sparkles, X } from "lucide-react";
import { api } from "../../../infrastructure/di/container";
import { mapError } from "../../../shared/errors/mapError";

interface Summary { summary: string; points: string[]; attention: string[] }
interface Outcome { aiEnabled: boolean; summary: Summary | null; reason?: "no_text" | "ai_failed" }

/**
 * Resumo do documento pela IA (POST /assistant/summarize). Só com o assistente de IA ligado na
 * organização; usa o texto do documento (extraído ou OCR) e as permissões de o descarregar.
 */
export function useDocumentSummary(documentId: string) {
  const [state, setState] = useState<{ busy: boolean; outcome: Outcome | null; error: string }>({ busy: false, outcome: null, error: "" });
  useEffect(() => { setState({ busy: false, outcome: null, error: "" }); }, [documentId]);
  const run = async () => {
    setState({ busy: true, outcome: null, error: "" });
    try {
      const r = await api.post<{ data: Outcome }>("/assistant/summarize", { documentId });
      setState({ busy: false, outcome: r.data, error: "" });
    } catch (err) {
      setState({ busy: false, outcome: null, error: mapError(err, "Não foi possível resumir o documento.") });
    }
  };
  const clear = () => setState({ busy: false, outcome: null, error: "" });
  return { ...state, run, clear };
}

export function DocumentSummaryCard({ busy, outcome, error, onClose }: { busy: boolean; outcome: Outcome | null; error: string; onClose: () => void }) {
  if (!busy && !outcome && !error) return null;
  const message = error || (outcome && !outcome.summary && (
    !outcome.aiEnabled ? "O assistente de IA está desligado nesta organização. Um administrador pode ligá-lo em Configurações → Organização."
      : outcome.reason === "no_text" ? "Este documento ainda não tem texto (uma digitalização à espera de OCR, ou só imagens)."
        : "A IA não conseguiu resumir agora. Tente daqui a pouco."));
  return (
    <div className="mx-5 mt-4 rounded-lg border border-docid-primary/30 bg-docid-primary/10 p-4 text-sm" data-testid="document-summary" role="status">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-docid-text"><Sparkles className="h-3.5 w-3.5" /> Resumo</p>
        <button type="button" onClick={onClose} aria-label="Fechar resumo" className="rounded p-1 text-docid-muted hover:text-docid-text"><X className="h-3.5 w-3.5" /></button>
      </div>
      {busy && <p className="text-docid-muted">A resumir…</p>}
      {message && <p className="text-docid-text">{message}</p>}
      {outcome?.summary && (
        <div className="space-y-2 text-docid-text">
          <p>{outcome.summary.summary}</p>
          {outcome.summary.points.length > 0 && <ul className="list-disc space-y-0.5 pl-5">{outcome.summary.points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
          {outcome.summary.attention.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-docid-tertiary">Atenção</p>
              <ul className="list-disc space-y-0.5 pl-5">{outcome.summary.attention.map((p, i) => <li key={i}>{p}</li>)}</ul>
            </div>
          )}
          <p className="text-xs text-docid-muted">Gerado pela IA a partir do texto do documento. Confirme no original antes de decidir.</p>
        </div>
      )}
    </div>
  );
}
