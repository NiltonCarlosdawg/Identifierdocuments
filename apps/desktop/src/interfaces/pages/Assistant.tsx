import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarClock, MessageSquareText, RotateCcw, Send } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { PageHeader } from "../components/docid-ui";
import { ValidityBadge } from "../components/documents/DocumentFields";
import { formatAmount } from "../../shared/documentFields";

interface Source {
  n: number; documentId: string; identifier: string; categoryName: string | null; counterparty: string | null;
  amount: string | null; currency: string | null; validUntil: string | null; filename: string | null; snippet: string;
  page?: number | null;
}
interface AskResult {
  answer: string | null; mode: "ai" | "search"; aiEnabled: boolean; sources: Source[]; cited: number[];
  period?: { from: string | null; to: string; label: string } | null;
}
interface Turn { question: string; result: AskResult }
interface HistoryRow extends AskResult { id: string; question: string; createdAt: string }

const EXAMPLES = ["O que expira este mês?", "Que contratos expiram nos próximos 3 meses?", "Facturas da Construtora Kwanza Norte", "Qual é a validade do contrato com a Sonangol?"];
const fmtDay = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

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
  // A conversa desta sessão fica só aqui; o servidor guarda o histórico por pessoa (últimas perguntas).
  const [turns, setTurns] = useState<Turn[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  const loadHistory = async () => {
    try {
      const r = await api.get<{ data: HistoryRow[] }>("/assistant/history?limit=10");
      setHistory(r.data || []);
    } catch { /* o histórico é um extra: sem ele a conversa continua */ }
  };
  useEffect(() => { void loadHistory(); }, []);

  const clearHistory = async () => {
    try {
      await api.delete("/assistant/history");
      setHistory([]);
    } catch (err) {
      setError(mapError(err, "Não foi possível apagar o histórico."));
    }
  };
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [turns.length, busy]);

  const ask = async (q: string) => {
    const text = q.trim();
    if (text.length < 3) return;
    setBusy(true); setError("");
    const last = turns.length ? turns[turns.length - 1] : undefined;
    try {
      const result = (await api.post<{ data: AskResult }>("/assistant/ask", {
        question: text,
        ...(turns.length ? {
          history: turns.slice(-3).map(t => ({ question: t.question, answer: t.result.answer })),
          contextDocumentIds: last ? last.result.sources.map((s: Source) => s.documentId) : [],
        } : {}),
      })).data;
      setTurns(ts => [...ts, { question: text, result }]);
      setQuestion("");
      void loadHistory();
    } catch (err) {
      setError(mapError(err, "Não foi possível perguntar ao assistente."));
    } finally { setBusy(false); }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Assistente" description="Pergunte sobre os documentos da organização. Só são usados os documentos que pode abrir."
        actions={turns.length ? <button type="button" onClick={() => { setTurns([]); setError(""); }} className="docid-button-secondary" data-testid="assistant-new"><RotateCcw className="h-4 w-4" /> Nova conversa</button> : undefined} />

      {turns.map((t, i) => <TurnView key={i} turn={t} last={i === turns.length - 1} />)}
      {busy && <p className="text-sm text-docid-muted" role="status">A procurar nos documentos…</p>}
      {error && <p className="text-sm text-docid-error" role="alert">{error}</p>}

      <form className="docid-panel space-y-3 p-5" onSubmit={e => { e.preventDefault(); void ask(question); }}>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input value={question} onChange={e => setQuestion(e.target.value)} maxLength={500}
            placeholder={turns.length ? "Continue a conversa (ex.: e desses, quais expiram este ano?)" : "Ex.: Que contratos com a Sonangol expiram este ano?"}
            className="docid-input w-full" data-testid="assistant-question" aria-label="Pergunta" />
          <button type="submit" disabled={busy || question.trim().length < 3} className="docid-button-primary" data-testid="assistant-ask"><Send className="h-4 w-4" /> Perguntar</button>
        </div>
        {turns.length === 0 && (
          <div className="flex flex-wrap gap-1.5">
            {EXAMPLES.map(x => <button key={x} type="button" onClick={() => { setQuestion(x); void ask(x); }} className="rounded-full bg-docid-surface-high px-2.5 py-1 text-xs text-docid-muted hover:text-docid-text">{x}</button>)}
          </div>
        )}
      </form>
      {history.length > 0 && (
        <section className="space-y-2" data-testid="assistant-history">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-docid-muted">Perguntas anteriores</p>
            <button type="button" onClick={() => void clearHistory()} className="text-xs text-docid-muted hover:text-docid-error">
              Apagar histórico
            </button>
          </div>
          <ul className="divide-y divide-docid-border rounded-lg border border-docid-border">
            {history.map(h => (
              <li key={h.id}>
                <button type="button" onClick={() => { setTurns([{ question: h.question, result: h }]); setError(""); }}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-docid-surface-high">
                  <span className="min-w-0 truncate text-sm text-docid-text">{h.question}</span>
                  <span className="shrink-0 text-[11px] text-docid-muted">
                    {h.sources.length} fonte{h.sources.length === 1 ? "" : "s"} · {new Date(h.createdAt).toLocaleDateString("pt-AO")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div ref={endRef} />
    </div>
  );
}

function TurnView({ turn, last }: { turn: Turn; last: boolean }) {
  const { question: asked, result } = turn;
  const shown = result.mode === "ai" && result.cited.length ? result.sources.filter(s => result.cited.includes(s.n)) : result.sources;
  return (
        <div className="space-y-4" data-testid={last ? "assistant-result" : "assistant-turn"} data-mode={result.mode}>
          <div className="docid-panel space-y-2 p-5">
            <p className="flex items-center gap-2 text-xs font-semibold text-docid-muted"><MessageSquareText className="h-3.5 w-3.5" /> {asked}</p>
            {result.period && (
              <p className="flex items-center gap-1.5 text-xs text-docid-muted" data-testid="assistant-period">
                <CalendarClock className="h-3.5 w-3.5" /> Validade {result.period.label}{result.period.from ? ` (${fmtDay(result.period.from)} a ${fmtDay(result.period.to)})` : ` (até ${fmtDay(result.period.to)})`}
              </p>
            )}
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
              <p className="text-xs font-semibold uppercase tracking-wide text-docid-muted">{result.mode === "ai" ? "Fontes" : "Documentos"}</p>
              {shown.map(s => (
                <Link key={s.documentId} to={`/documentos?q=${encodeURIComponent(s.identifier)}&doc=${s.documentId}`} className="docid-panel block p-4 transition hover:ring-1 hover:ring-docid-primary" data-testid="assistant-source">
                  <div className="flex flex-wrap items-center gap-2">
                    {result.mode === "ai" && <span className="rounded bg-docid-primary/15 px-1.5 text-xs font-semibold text-docid-primary-soft">[{s.n}]</span>}
                    <span className="font-mono text-sm font-semibold text-docid-text">{s.identifier}</span>
                    {s.categoryName && <span className="text-xs text-docid-muted">{s.categoryName}</span>}
                    {s.page ? <span className="rounded-full bg-docid-surface-high px-2 py-0.5 text-[11px] text-docid-muted">página {s.page}</span> : null}
                    <ValidityBadge validUntil={s.validUntil} />
                  </div>
                  {(s.counterparty || s.amount) && <p className="mt-1 text-xs text-docid-text">{[s.counterparty, s.amount && formatAmount(s.amount, s.currency)].filter(Boolean).join(" · ")}</p>}
                  {s.snippet && <p className="mt-1 line-clamp-2 text-xs text-docid-muted">{s.snippet}</p>}
                </Link>
              ))}
            </div>
          )}
        </div>
  );
}
