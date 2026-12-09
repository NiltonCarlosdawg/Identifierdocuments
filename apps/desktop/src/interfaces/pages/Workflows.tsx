import { useEffect, useState } from "react";
import { useAuthStore } from "../stores/authStore";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { PageHeader, StatusChip, EmptyState } from "../components/docid-ui";
import { ThumbsUp, ThumbsDown, Clock } from "lucide-react";

interface Pending { id: string; documentId: string; title: string | null; startedAt: string; identifier: string; stepName: string; dueDays: number | null }

export default function Workflows() {
  const [rows, setRows] = useState<Pending[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    setLoading(true); setError("");
    try {
      const r = await api.get<{ data: Pending[] }>("/workflows/pending");
      setRows(r.data || []);
    } catch (err) { setError(mapError(err, "Não foi possível carregar os fluxos.")); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const decide = async (id: string, decision: "approved" | "rejected") => {
    if (decision === "rejected" && !notes[id]?.trim()) { setError("Diga por que motivo recusa."); return; }
    setBusy(id); setError("");
    try {
      await api.post(`/workflows/${id}/decide`, { decision, notes: notes[id] || undefined });
      await load();
    } catch (err) { setError(mapError(err, "Não foi possível decidir.")); }
    finally { setBusy(null); }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Fluxos de aprovação" description="Etapas à minha espera de decisão" />
      {error && <div className="rounded-lg border border-docid-error/30 bg-docid-error/10 px-4 py-3 text-sm text-docid-error">{error}</div>}
      {loading ? <p className="text-sm text-docid-muted">A carregar…</p>
        : rows.length === 0 ? <EmptyState>Nenhum fluxo à sua espera.</EmptyState>
        : (
          <div className="space-y-3">
            {rows.map(r => (
              <div key={r.id} className="docid-panel p-5 space-y-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-sm font-semibold">{r.identifier}</p>
                    <p className="text-xs text-docid-muted">{r.title || "Fluxo"} · etapa: {r.stepName}</p>
                    <p className="text-xs text-docid-muted mt-1">Iniciado em {new Date(r.startedAt).toLocaleString("pt-AO")}</p>
                    {r.dueDays && <StatusChip tone="warning"><Clock className="mr-1 h-3 w-3" />prazo {r.dueDays} dias</StatusChip>}
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button onClick={() => decide(r.id, "approved")} disabled={busy === r.id} className="flex items-center gap-2 rounded-lg bg-docid-secondary px-3 py-2 text-sm font-medium text-docid-on-secondary"><ThumbsUp className="h-4 w-4" /> Aprovar</button>
                    <button onClick={() => decide(r.id, "rejected")} disabled={busy === r.id} className="docid-button-secondary px-3 py-2 text-sm"><ThumbsDown className="h-4 w-4" /> Rejeitar</button>
                  </div>
                </div>
                <textarea value={notes[r.id] || ""} onChange={e => setNotes(n => ({ ...n, [r.id]: e.target.value }))} className="docid-input w-full" rows={2} placeholder="Motivo (obrigatório ao rejeitar)…" />
              </div>
            ))}
          </div>
        )}
    </div>
  );
}
