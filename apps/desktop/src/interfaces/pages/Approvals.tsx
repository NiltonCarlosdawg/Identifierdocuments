import { useEffect, useState } from "react";
import { useAuthStore } from "../stores/authStore";
import { plural } from "../../shared/helpers/plural";
import { api } from "../../infrastructure/di/container";
import { PageHeader, StatusChip, EmptyState, OfflineNotice, Tabs } from "../components/docid-ui";
import { useOfflineCache } from "../hooks/useOfflineCache";
import { mapError } from "../../shared/errors/mapError";
import { ThumbsUp, ThumbsDown, Forward, X, Clock } from "lucide-react";

interface ApprovalRow { id: string; type: string; status: string; notes: string | null; requestedAt: string; resolvedAt: string | null; sector: { id: string; name: string } | null; supervisor: { id: string; fullName: string } | null; requesterId: string | null; document: { id: string; uploadedBy: string | null; identifier: { identifier: string; category: { name: string } } | null } | null; }

const TYPE_LABELS: Record<string, string> = {
  access_request: "Pedido de Acesso",
  cross_sector: "Partilha entre setores",
};

function SkeletonApproval() {
  return (
    <div className="docid-panel p-5 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="animate-pulse rounded bg-docid-surface-high h-4 w-1/3 font-mono" />
          <div className="animate-pulse rounded bg-docid-surface-high h-3 w-1/2 mt-1" />
        </div>
      </div>
      <div className="space-y-2 text-xs">
        {[1, 2, 3].map(index => (
          <div key={index} className="animate-pulse rounded bg-docid-surface-high h-3 w-2/3" />
        ))}
      </div>
    </div>
  );
}

/** Pedidos pendentes há este número de dias ou mais ficam assinalados (e geram lembrete diário). */
const STALE_DAYS = 3;
const daysSince = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);

interface Approver { id: string; fullName: string }

export default function Approvals() {
  const me = useAuthStore(s => s.user?.id);
  const [rows, setRows] = useState<ApprovalRow[]>([]);
  const [tab, setTab] = useState<"pending" | "resolved">("pending");
  // Decisão em lote: só os pedidos que a pessoa pode decidir (nunca os seus).
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<"approved" | "rejected" | null>(null);
  const [batchNotes, setBatchNotes] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchMsg, setBatchMsg] = useState("");
  const [approvers, setApprovers] = useState<Approver[]>([]);
  useEffect(() => { api.get<{ data: Approver[] }>("/approvals/approvers").then(r => setApprovers(r.data || [])).catch(() => {}); }, []);

  const listParams = tab === "pending" ? "status=pending" : "";

  const { loading, error, isStale, cachedAt, refresh } = useOfflineCache<ApprovalRow[]>({
    endpoint: "/approvals",
    params: listParams,
    fetcher: async () => {
      const status = tab === "pending" ? "pending" : undefined;
      const params = status ? `?status=${status}` : "";
      const res = await api.get<{ data: ApprovalRow[] }>(`/approvals${params}`);
      return res.data || [];
    },
    onData: setRows,
  });
  const decidable = (r: ApprovalRow) => r.status === "pending" && r.requesterId !== me;
  // Mudar de separador limpa a seleção. Quando a lista é recarregada (em segundo plano, depois de
  // decidir), só saem os pedidos que já não estão pendentes: antes, uma atualização a meio
  // apagava a seleção e a confirmação que a pessoa ia carregar.
  // (As linhas do separador anterior saem logo, para não aparecerem no outro enquanto carrega.)
  useEffect(() => { setChecked(new Set()); setBatch(null); setRows([]); }, [tab]);
  useEffect(() => {
    setChecked(prev => {
      const still = new Set(rows.filter(r => prev.has(r.id) && decidable(r)).map(r => r.id));
      if (still.size === 0) setBatch(null);
      return still.size === prev.size ? prev : still;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  const toggle = (id: string) => setChecked(c => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const runBatch = async () => {
    if (!batch) return;
    setBatchBusy(true); setBatchMsg("");
    try {
      const r = await api.post<{ data: { done: number; failed: number; results: { ok: boolean; error?: string }[] } }>("/approvals/batch", { ids: [...checked], status: batch, notes: batchNotes || undefined });
      const verb = batch === "approved" ? "aprovado" : "rejeitado";
      setBatchMsg(`${plural(r.data.done, `pedido ${verb}`, `pedidos ${verb}s`)}${r.data.failed ? `; ${r.data.failed} não foram possíveis (${r.data.results.find(x => !x.ok)?.error ?? "erro"})` : ""}.`);
      setBatch(null); setBatchNotes("");
      refresh();
    } catch (err) {
      setBatchMsg(mapError(err, "Não foi possível decidir os pedidos."));
    } finally { setBatchBusy(false); }
  };

  const pendingCount = rows.filter(r => r.status === "pending").length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Aprovações"
        description="Documentos pendentes de aprovação entre setores"
      />
      <Tabs label="Aprovações" value={tab} onChange={setTab} items={[
        { value: "pending", label: "Pendentes", count: pendingCount, countTone: "error" },
        { value: "resolved", label: "Histórico" },
      ]} />
      {error && <div className="rounded-lg border border-docid-error/30 bg-docid-error/10 px-4 py-3 text-sm text-docid-error">{error}</div>}
      {isStale && <OfflineNotice cachedAt={cachedAt} onRetry={refresh} />}
      <div className="space-y-3">
        {batchMsg && <p className="rounded-lg bg-docid-surface-low px-4 py-2.5 text-sm text-docid-text" role="status" data-testid="approvals-bulk-result">{batchMsg}</p>}
        {loading && rows.length === 0 ? (
          <div className="grid grid-cols-1 gap-3 p-6">
            {[...Array(3)].map((_, index) => <SkeletonApproval key={index} />)}
          </div>
        ) : rows.length === 0 ? (
          <EmptyState>{tab === "pending" ? "Nenhuma aprovação pendente." : "Nenhum histórico de aprovações."}</EmptyState>
        ) : (
          <>
            {tab === "pending" && checked.size > 0 && (
              <div className="rounded-lg border border-docid-primary/40 bg-docid-primary/10 p-3 text-sm" data-testid="approvals-bulk-bar">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mr-2 font-medium text-docid-text">{plural(checked.size, "selecionado", "selecionados")}</span>
                  <button type="button" onClick={() => setBatch("approved")} className="inline-flex items-center gap-1.5 rounded-lg bg-docid-secondary px-3 py-1.5 text-xs font-medium text-docid-on-secondary" data-testid="bulk-approve"><ThumbsUp className="h-3.5 w-3.5" /> Aprovar</button>
                  <button type="button" onClick={() => setBatch("rejected")} className="docid-button-secondary px-3 py-1.5 text-xs" data-testid="bulk-reject"><ThumbsDown className="h-3.5 w-3.5" /> Rejeitar</button>
                  <button type="button" onClick={() => setChecked(new Set())} className="ml-auto inline-flex items-center gap-1 text-xs text-docid-muted hover:text-docid-text"><X className="h-3.5 w-3.5" /> Limpar</button>
                </div>
                {batch && (
                  <div className="mt-3 space-y-2">
                    <textarea value={batchNotes} onChange={e => setBatchNotes(e.target.value)} className="docid-input w-full" rows={2} placeholder="Nota para todos (opcional)…" />
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setBatch(null)} className="docid-button-secondary">Voltar</button>
                      <button type="button" onClick={runBatch} disabled={batchBusy} data-testid="bulk-confirm" className={`docid-button-primary ${batch === "approved" ? "bg-docid-secondary text-docid-on-secondary" : "bg-docid-error text-docid-on-error"}`}>
                        {batchBusy ? "A processar…" : `${batch === "approved" ? "Aprovar" : "Rejeitar"} ${plural(checked.size, "pedido", "pedidos")}`}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {rows.map(row => (
              <ApprovalCard key={row.id} row={row} onResolved={refresh} approvers={approvers}
                selectable={tab === "pending" && decidable(row)} selected={checked.has(row.id)} onToggle={() => toggle(row.id)} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function ApprovalCard({ row, onResolved, approvers, selectable, selected, onToggle }: {
  row: ApprovalRow; onResolved: () => void; approvers: Approver[]; selectable: boolean; selected: boolean; onToggle: () => void;
}) {
  const [forwarding, setForwarding] = useState(false);
  const [forwardTo, setForwardTo] = useState("");
  const forwardOptions = approvers.filter(a => a.id !== row.requesterId && a.id !== row.supervisor?.id);
  const handleForward = async () => {
    if (!forwardTo) return;
    setError(""); setLoading(true);
    try {
      await api.post(`/approvals/${row.id}/forward`, { userId: forwardTo });
      setForwarding(false); onResolved();
    } catch (err) { setError(mapError(err, "Não foi possível encaminhar o pedido.")); } finally { setLoading(false); }
  };
  const waiting = row.status === "pending" ? daysSince(row.requestedAt) : 0;
  const [showResolve, setShowResolve] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<ApprovalRow | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [action, setAction] = useState<"approved" | "rejected">("approved");
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const toggleDetail = async () => {
    if (expanded) { setExpanded(false); return; }
    setExpanded(true); setDetailError(""); setDetailLoading(true);
    try {
      const res = await api.get<{ data: ApprovalRow }>(`/approvals/${row.id}`);
      setDetail(res.data);
    } catch (err: unknown) {
      setDetailError(mapError(err, "Não foi possível carregar os detalhes."));
    } finally {
      setDetailLoading(false);
    }
  };

  const handleResolve = async () => {
    setError(""); setLoading(true);
    try {
      await api.patch(`/approvals/${row.id}`, { status: action, notes: notes || undefined });
      setShowResolve(false);
      onResolved();
    } catch (err: any) { setError(mapError(err, "Não foi possível concluir a aprovação.")); } finally { setLoading(false); }
  };

  const label = row.type === "access_request" ? "Pedido de Acesso" : row.type === "cross_sector" ? "Partilha entre setores" : "Aprovação";
  const docId = row.document?.identifier?.identifier || "Documento";

  const statusTone = row.status === "pending" ? "warning" as const : row.status === "approved" ? "success" as const : "error" as const;

  return (
    <div className={`docid-panel p-5 ${selected ? "ring-1 ring-docid-primary" : ""}`}>
      <div className="flex items-start justify-between gap-4">
        {selectable && <input type="checkbox" checked={selected} onChange={onToggle} className="mt-1" aria-label={`Selecionar ${docId}`} />}
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold">{docId}</span>
            {row.status === "pending" && waiting >= 1 && (
              <StatusChip tone={waiting >= STALE_DAYS ? "warning" : "neutral"}><Clock className="mr-1 h-3 w-3" />há {plural(waiting, "dia", "dias")}</StatusChip>
            )}
            <StatusChip tone={statusTone}>
              {row.status === "pending" ? "Pendente" : row.status === "approved" ? "Aprovado" : "Rejeitado"}
            </StatusChip>
          </div>
          <p className="text-xs text-docid-muted">
            {label}
            {row.sector && <span> · Sector: {row.sector.name}</span>}
            {row.supervisor && <span> · Supervisor: {row.supervisor.fullName}</span>}
          </p>
          <p className="text-xs text-docid-muted mt-1">
            Pedido: {new Date(row.requestedAt).toLocaleString("pt-AO")}{row.resolvedAt && ` · Resolvido: ${new Date(row.resolvedAt).toLocaleString("pt-AO")}`}
          </p>
          {row.notes && <p className="mt-2 text-sm text-docid-muted italic">"{row.notes}"</p>}
          <button type="button" onClick={() => void toggleDetail()} className="mt-2 text-xs text-docid-link underline">{expanded ? "Ocultar detalhe" : "Ver detalhe"}</button>
        </div>
        {row.status === "pending" && !showResolve && !forwarding && selectable && (
          <div className="flex shrink-0 flex-wrap justify-end gap-2">
            <button onClick={() => { setAction("approved"); setShowResolve(true); }} className="flex items-center gap-2 rounded-lg bg-docid-secondary px-3 py-2 text-sm font-medium text-docid-on-secondary transition hover:brightness-110"><ThumbsUp className="h-4 w-4" /> Aprovar</button>
            <button onClick={() => { setAction("rejected"); setShowResolve(true); }} className="flex items-center gap-2 rounded-lg border border-docid-border px-3 py-2 text-sm font-medium text-docid-text transition hover:bg-docid-surface-high"><ThumbsDown className="h-4 w-4" /> Rejeitar</button>
            {forwardOptions.length > 0 && <button onClick={() => setForwarding(true)} title="Passar o pedido a outra pessoa (ausência, férias)" className="flex items-center gap-2 rounded-lg border border-docid-border px-3 py-2 text-sm font-medium text-docid-text transition hover:bg-docid-surface-high"><Forward className="h-4 w-4" /> Encaminhar</button>}
          </div>
        )}
      </div>

      {expanded && (
        <div className="mt-4 rounded-lg border border-docid-border bg-docid-surface-low p-4 text-xs text-docid-muted">
          {detailLoading && <p>A carregar detalhe...</p>}
          {detailError && <p className="text-docid-error">{detailError}</p>}
          {detail && (
            <div className="grid grid-cols-2 gap-3">
              <div><p className="text-docid-outline">Tipo</p><p className="font-medium text-docid-text">{TYPE_LABELS[detail.type] ?? "Pedido"}</p></div>
              <div><p className="text-docid-outline">Requerente</p><p className="font-medium text-docid-text">{detail.requesterId ? "Utilizador da organização" : "Não identificado"}</p></div>
              <div><p className="text-docid-outline">Documento</p><p className="font-medium text-docid-text">{detail.document?.identifier?.identifier || "Documento"}</p></div>
              <div><p className="text-docid-outline">Categoria</p><p className="font-medium text-docid-text">{detail.document?.identifier?.category?.name || "Não indicada"}</p></div>
              <div><p className="text-docid-outline">Resolvido em</p><p className="font-medium text-docid-text">{detail.resolvedAt ? new Date(detail.resolvedAt).toLocaleString("pt-AO") : "-"}</p></div>
              <div><p className="text-docid-outline">Notas</p><p className="font-medium text-docid-text">{detail.notes || "-"}</p></div>
            </div>
          )}
        </div>
      )}

      {forwarding && (
        <div className="mt-4 space-y-3 rounded-lg border border-docid-border bg-docid-surface-low p-4">
          <p className="text-sm font-medium">Encaminhar para quem decide</p>
          {error && <p className="text-xs text-docid-error">{error}</p>}
          <select value={forwardTo} onChange={e => setForwardTo(e.target.value)} className="docid-input w-full" aria-label="Pessoa que passa a decidir">
            <option value="">Escolher…</option>
            {forwardOptions.map(a => <option key={a.id} value={a.id}>{a.fullName}</option>)}
          </select>
          <div className="flex gap-2">
            <button onClick={() => setForwarding(false)} className="docid-button-secondary flex-1">Voltar</button>
            <button onClick={handleForward} disabled={loading || !forwardTo} className="docid-button-primary flex-1">{loading ? "A encaminhar…" : "Encaminhar"}</button>
          </div>
        </div>
      )}

      {showResolve && (
        <div className="mt-4 rounded-lg border border-docid-border bg-docid-surface-low p-4 space-y-3">
          <p className="text-sm font-medium">{action === "approved" ? "Confirmar aprovação" : "Confirmar rejeição"}</p>
          {error && <p className="text-xs text-docid-error">{error}</p>}
          <textarea value={notes} onChange={e => setNotes(e.target.value)} className="docid-input w-full" rows={2} placeholder="Notas (opcional)..." />
          <div className="flex gap-2">
            <button onClick={() => setShowResolve(false)} className="docid-button-secondary flex-1">Voltar</button>
            <button onClick={handleResolve} disabled={loading} className={`docid-button-primary flex-1 ${action === "approved" ? "bg-docid-secondary text-docid-on-secondary" : "bg-docid-error text-docid-on-error"}`}>
              {loading ? "A processar..." : action === "approved" ? "Aprovar" : "Rejeitar"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
