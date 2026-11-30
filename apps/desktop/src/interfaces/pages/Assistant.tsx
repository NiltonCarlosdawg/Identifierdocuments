import { useState } from "react";
import { Link } from "react-router-dom";
import { MessageSquareText, Send } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { PageHeader } from "../components/docid-ui";
import { ValidityBadge } from "../components/documents/DocumentFields";
import { formatAmount } from "../../shared/documentFields";

interface Source {
  n: number; documentId: string; identifier: string; categoryName: string | null; counterparty: string | null;
  amount: string | null; currency: string | null; validUntil: string | null; filename: string | null; snippet: string;
}
interface AskResult { answer: string | null; mode: "ai" | "search"; aiEnabled: boolean; sources: Source[]; cited: number[] }

const EXAMPLES = ["Que contratos expiram nos próximos 3 meses?", "Facturas da Construtora Kwanza Norte", "Qual é a validade do contrato com a Sonangol?"];

/** "… [1] … [2]" → texto com as referências destacadas. */
function AnswerText({ text }: { text: string }) {
  const parts = text.split(/(\[\d+\])/g);
  return <p className="whitespace-pre-wrap text-sm leading-relaxed text-docid-text" data-testid="assistant-answer">
    {parts.map((p, i) => /^\[\d+\]$/.test(p) ? <sup key={i} className="mx-0.5 font-semibold text-docid-primary-soft">{p}</sup> : <span key={i}>{p}</span>)}
  </p>;
}

/**
 * Perguntas sobre os documentos. O servidor só usa os documentos que a pessoa pode abrir; com o
 * assistente de IA ligado na organização, responde por escrito e cita as fontes.
 */
export default function Assistant() {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<AskResult | null>(null);
  const [asked, setAsked] = useState("");

  const ask = async (q: string) => {
    const text = q.trim();
    if (text.length < 3) return;
    setBusy(true); setError(""); setResult(null); setAsked(text);
    try {
      setResult((await api.post<{ data: AskResult }>("/assistant/ask", { question: text })).data);
    } catch (err) {
      setError(mapError(err, "Não foi possível perguntar ao assistente."));
    } finally { setBusy(false); }
  };

  const shown = result ? (result.mode === "ai" && result.cited.length ? result.sources.filter(s => result.cited.includes(s.n)) : result.sources) : [];
  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Assistente" description="Pergunte sobre os documentos da organização. Só são usados os documentos que pode abrir." />
      <form className="docid-panel space-y-3 p-5" onSubmit={e => { e.preventDefault(); void ask(question); }}>
        <div className="flex gap-2">
          <input value={question} onChange={e => setQuestion(e.target.value)} maxLength={500} placeholder="Ex.: Que contratos com a Sonangol expiram este ano?"
            className="docid-input w-full" data-testid="assistant-question" aria-label="Pergunta" />
          <button type="submit" disabled={busy || question.trim().length < 3} className="docid-button-primary" data-testid="assistant-ask"><Send className="h-4 w-4" /> Perguntar</button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {EXAMPLES.map(x => <button key={x} type="button" onClick={() => { setQuestion(x); void ask(x); }} className="rounded-full bg-docid-surface-high px-2.5 py-1 text-[11px] text-docid-muted hover:text-docid-text">{x}</button>)}
        </div>
      </form>

      {busy && <p className="text-sm text-docid-muted" role="status">A procurar nos documentos…</p>}
      {error && <p className="text-sm text-docid-error" role="alert">{error}</p>}

      {result && (
        <div className="space-y-4" data-testid="assistant-result" data-mode={result.mode}>
          <div className="docid-panel space-y-2 p-5">
            <p className="flex items-center gap-2 text-[11px] font-semibold text-docid-muted"><MessageSquareText className="h-3.5 w-3.5" /> {asked}</p>
            {result.answer ? <AnswerText text={result.answer} />
              : result.sources.length ? (
                <p className="text-sm text-docid-text" data-testid="assistant-search-note">
                  Encontrei {result.sources.length} documento{result.sources.length === 1 ? "" : "s"} relacionado{result.sources.length === 1 ? "" : "s"}.
                  {!result.aiEnabled && " O assistente de IA está desligado nesta organização, por isso mostro só os documentos. Um administrador pode ligá-lo em Configurações → Organização."}
                </p>
              ) : <p className="text-sm text-docid-text" data-testid="assistant-empty">Não encontrei documentos sobre isto, entre os que pode abrir.</p>}
          </div>
          {shown.length > 0 && (
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-docid-muted">{result.mode === "ai" ? "Fontes" : "Documentos"}</p>
              {shown.map(s => (
                <Link key={s.documentId} to={`/documentos?q=${encodeURIComponent(s.identifier)}&doc=${s.documentId}`} className="docid-panel block p-4 transition hover:ring-1 hover:ring-docid-primary" data-testid="assistant-source">
                  <div className="flex flex-wrap items-center gap-2">
                    {result.mode === "ai" && <span className="rounded bg-docid-primary/15 px-1.5 text-[11px] font-semibold text-docid-primary-soft">[{s.n}]</span>}
                    <span className="font-mono text-sm font-semibold text-docid-text">{s.identifier}</span>
                    {s.categoryName && <span className="text-xs text-docid-muted">{s.categoryName}</span>}
                    <ValidityBadge validUntil={s.validUntil} />
                  </div>
                  {(s.counterparty || s.amount) && <p className="mt-1 text-xs text-docid-text">{[s.counterparty, s.amount && formatAmount(s.amount, s.currency)].filter(Boolean).join(" · ")}</p>}
                  {s.snippet && <p className="mt-1 line-clamp-2 text-xs text-docid-muted">{s.snippet}</p>}
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
