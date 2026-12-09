import { useCallback, useEffect, useState } from "react";
import { CalendarDays, Download, FileBarChart } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { useAuthStore } from "../stores/authStore";

/**
 * Configurações → Organização (administradores): relatório do mês (0059).
 * Mostra os números da organização e descarrega o mesmo em CSV.
 */
interface Report {
  month: string;
  identifiers: { total: number; byStatus: Record<string, number> };
  documents: { total: number; uploaded: number };
  signatures: { completed: number };
  workflows: { approved: number; rejected: number };
  retention: { deleted: number };
  byCategory: Array<{ category: string; total: number }>;
  bySector: Array<{ sector: string; total: number }>;
  days: Array<{ day: string; identifiers: number }>;
}

const STATUS_LABEL: Record<string, string> = {
  pending: "Pendentes", attached: "Com documento", cancelled: "Anulados", expired: "Expirados",
};

export default function ReportsSettings() {
  const isAdmin = useAuthStore(s => s.user?.roles?.includes("ORG_ADMIN")) ?? false;
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const r = await api.get<{ data: Report }>(`/reports/monthly?month=${encodeURIComponent(month)}`);
      setReport(r.data);
    } catch (err) {
      setError(mapError(err, "Não foi possível carregar o relatório."));
      setReport(null);
    }
  }, [month]);

  useEffect(() => { void load(); }, [load]);

  const download = async () => {
    setBusy(true); setError("");
    try {
      const blob = await api.getBlob(`/reports/monthly.csv?month=${encodeURIComponent(month)}`);
      if (!blob) throw new Error("vazio");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `relatorio-${month}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setError(mapError(err, "Não foi possível descarregar o relatório."));
    } finally { setBusy(false); }
  };

  if (!isAdmin) return <p className="text-sm text-docid-muted">Só um administrador vê os relatórios.</p>;

  const card = (label: string, value: number | string, hint?: string) => (
    <div key={label} className="rounded-lg border border-docid-border p-3">
      <p className="text-[11px] uppercase tracking-wider text-docid-muted">{label}</p>
      <p className="mt-1 font-mono text-lg text-docid-text">{value}</p>
      {hint && <p className="text-[11px] text-docid-muted">{hint}</p>}
    </div>
  );

  return (
    <div className="docid-panel space-y-4 p-5" data-testid="reports-settings">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><FileBarChart className="h-4 w-4" /> Relatório do mês</h3>
          <p className="mt-1 text-xs text-docid-muted">Identificadores, documentos, assinaturas, fluxos e eliminações da organização.</p>
        </div>
        <div className="flex items-end gap-2">
          <label className="text-xs text-docid-muted">Mês
            <input type="month" value={month} onChange={e => setMonth(e.target.value)} className="docid-input mt-1 text-sm" />
          </label>
          <button onClick={() => void download()} disabled={busy} className="docid-button-secondary text-xs">
            <Download className="h-3.5 w-3.5" /> {busy ? "A preparar…" : "CSV"}
          </button>
        </div>
      </div>

      {error && <p className="rounded-lg border border-docid-error/30 bg-docid-error/10 p-2 text-xs text-docid-error" role="alert">{error}</p>}
      {!report ? <p className="text-sm text-docid-muted">A carregar…</p> : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {card("Identificadores", report.identifiers.total)}
            {card("Documentos enviados", report.documents.uploaded, `${report.documents.total} no total`)}
            {card("Assinaturas", report.signatures.completed)}
            {card("Fluxos aprovados", report.workflows.approved, `${report.workflows.rejected} recusados`)}
            {card("Eliminados", report.retention.deleted, "pela retenção")}
            {card("Categorias", report.byCategory.length)}
          </div>

          {Object.keys(report.identifiers.byStatus).length > 0 && (
            <p className="text-xs text-docid-muted">
              {Object.entries(report.identifiers.byStatus).map(([status, n]) => `${STATUS_LABEL[status] ?? status}: ${n}`).join(" · ")}
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            {report.byCategory.length > 0 && (
              <div>
                <p className="mb-1 flex items-center gap-1 text-xs font-medium text-docid-muted"><CalendarDays className="h-3.5 w-3.5" /> Por categoria</p>
                <table className="w-full text-xs">
                  <tbody>
                    {report.byCategory.map(c => (
                      <tr key={c.category} className="border-b border-docid-border last:border-0">
                        <td className="py-1 text-docid-text">{c.category}</td>
                        <td className="py-1 text-right font-mono text-docid-text">{c.total}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {report.bySector.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium text-docid-muted">Por setor</p>
                <table className="w-full text-xs">
                  <tbody>
                    {report.bySector.map(s => (
                      <tr key={s.sector} className="border-b border-docid-border last:border-0">
                        <td className="py-1 text-docid-text">{s.sector}</td>
                        <td className="py-1 text-right font-mono text-docid-text">{s.total}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
