import { useEffect, useRef, useState } from "react";
import { IS_WEB } from "../../shared/platform";
import { plural } from "../../shared/helpers/plural";
import { Link, useNavigate } from "react-router-dom";
import {
  Fingerprint,
  FileText,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Clock,
  Hash,
  CloudOff,
  Upload,
  Inbox,
  FolderOpen,
  ArrowRight,
  Plus,
  Scan,
} from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { useAuthStore } from "../stores/authStore";
import { useOfflineCache } from "../hooks/useOfflineCache";
import { pendingCount, useQueueStore } from "../stores/queueStore";
import { PageHeader, MetricCard, StatusChip, EmptyState, OfflineNotice } from "../components/docid-ui";
import MyWork from "../components/dashboard/MyWork";

interface StatsData {
  identifiers: {
    total: number;
    byStatus: Record<string, number>;
    byCategory: { category: string; cnt: number }[];
  };
  documents: {
    total: number;
    verificationFailures: number;
  };
  activity?: { date: string; identifiers: number; documents: number }[];
}

interface ApprovalRow {
  id: string;
  type: string;
  status: string;
  requestedAt: string;
  sector: { id: string; name: string } | null;
  supervisor: { id: string; fullName: string } | null;
  document: { id: string; identifier: { identifier: string } | null } | null;
}

interface DocRow {
  id: string;
  filename: string;
  status: string;
  createdAt: string;
  uploadedBy: string | null;
  identifier: { id: string; identifier: string } | null;
}

const STATUS_LABELS: Record<string, string> = {
  draft: "Rascunho",
  active: "Ativo",
  attached: "Anexado",
  cancelled: "Cancelado",
};

const STATUS_ICONS: Record<string, typeof Clock> = {
  draft: Clock,
  active: CheckCircle,
  attached: CheckCircle,
  cancelled: XCircle,
};

const STATUS_TONES: Record<string, string> = {
  draft: "text-docid-muted",
  active: "text-docid-secondary",
  attached: "text-docid-primary-soft",
  cancelled: "text-docid-error",
};

function SkeletonLine({ className = "h-4 w-full" }: { className?: string }) {
  return <div className={`animate-pulse rounded bg-docid-surface-high ${className}`} />;
}

function SkeletonMetric() {
  return (
    <div className="docid-panel p-5">
      <div className="flex items-center justify-between mb-3">
        <SkeletonLine className="h-4 w-20" />
        <SkeletonLine className="h-5 w-5 rounded-full" />
      </div>
      <SkeletonLine className="h-3 w-32 mt-1" />
      <SkeletonLine className="h-10 w-24 mt-3" />
    </div>
  );
}

export default function Dashboard() {
  const user = useAuthStore(s => s.user);
  const [stats, setStats] = useState<StatsData | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRow[]>([]);
  const [recentDocs, setRecentDocs] = useState<DocRow[]>([]);

  const queueItems = useQueueStore(s => s.items);
  const queueOnline = useQueueStore(s => s.online);
  const queueRefresh = useQueueStore(s => s.refresh);
  const setQueuePanelOpen = useQueueStore(s => s.setPanelOpen);
  const queuePending = pendingCount(queueItems);

  useEffect(() => { queueRefresh().catch(() => {}); }, [queueRefresh]);

  const isAdmin = (user?.roles || []).includes("ORG_ADMIN");
  const canApprove = isAdmin || (user?.roles || []).includes("SECTOR_SUPERVISOR");
  const statsEndpoint = isAdmin ? "/tenants/me/stats" : "/stats";
  const { loading, error, isStale, cachedAt, refresh } = useOfflineCache<StatsData>({
    endpoint: statsEndpoint,
    fetcher: async () => {
      const res = await api.get<{ data: StatsData }>(statsEndpoint);
      return res.data;
    },
    onData: data => setStats(data),
  });

  useOfflineCache<ApprovalRow[]>({
    endpoint: "/approvals",
    params: "status=pending",
    fetcher: async () => {
      const res = await api.get<{ data: ApprovalRow[] }>("/approvals?status=pending");
      return res.data || [];
    },
    onData: setApprovals,
  });

  useOfflineCache<DocRow[]>({
    endpoint: "/documents",
    params: "limit=5",
    fetcher: async () => {
      const res = await api.get<{ data: DocRow[]; meta: { total: number; page: number; limit: number } }>("/documents?page=1&limit=5");
      return res.data || [];
    },
    onData: setRecentDocs,
  });

  const totalIdentifiers = stats?.identifiers.total ?? 0;
  const activeIdentifiers = stats?.identifiers.byStatus?.active ?? 0;
  const totalDocs = stats?.documents.total ?? 0;
  const failDocs = stats?.documents.verificationFailures ?? 0;


  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        title="Dashboard"
        description={`Bem-vindo de volta, ${user?.fullName || "utilizador"}. ${user?.organization ? `Organização: ${user.organization}` : ""}`}
        actions={(
          <div className="flex items-center gap-2">
            <button
              onClick={refresh}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg border border-docid-border bg-docid-surface-low px-3 py-2 text-sm font-medium text-docid-text transition hover:bg-docid-surface-high disabled:opacity-50"
            >
              <Clock className="h-4 w-4" /> Atualizar
            </button>
            <NewMenu />
          </div>
        )}
      />

      {/* Error / offline notices */}
      {error && (
        <div className="rounded-lg border border-docid-error/30 bg-docid-error/10 px-4 py-3 text-sm text-docid-error">
          {error}
          <button onClick={refresh} className="mt-2 inline-flex items-center gap-1 underline underline-offset-4 hover:text-docid-text">
            Tentar novamente <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {isStale && <OfflineNotice cachedAt={cachedAt} onRetry={refresh} />}

      {/* O meu trabalho: antes dos números da organização */}
      <MyWork approvals={approvals} canApprove={canApprove} />

      {/* Loading state */}
      {loading && !stats && (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          {[...Array(4)].map((_, index) => <SkeletonMetric key={index} />)}
        </div>
      )}

      {/* Empty state */}
      {!loading && !error && !stats && (
        <EmptyState>Nenhum dado disponível.</EmptyState>
      )}

      {/* Content */}
      {stats && (
        <>
          <h2 className="pt-2 text-base font-semibold text-docid-text">Visão geral {isAdmin ? "da organização" : "do setor"}</h2>
          {/* Metric cards */}
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <MetricCard
              label="Identificadores totais"
              value={totalIdentifiers}
              icon={Fingerprint}
              accent="text-docid-primary-soft"
            />
            <MetricCard
              label="Documentos"
              value={totalDocs}
              icon={FileText}
              accent="text-docid-secondary"
            />
            <MetricCard
              label="Identificadores ativos"
              value={activeIdentifiers}
              icon={CheckCircle}
              accent={totalIdentifiers > 0 ? "text-docid-secondary" : "text-docid-muted"}
              badge={totalIdentifiers > 0 ? `${Math.round((activeIdentifiers / totalIdentifiers) * 100)}%` : "—"}
            />
            <MetricCard
              label="Falhas de verificação"
              value={failDocs}
              icon={AlertTriangle}
              accent={failDocs > 0 ? "text-docid-error" : "text-docid-secondary"}
              badge={failDocs > 0 ? "Atenção" : "OK"}
              />
          </div>

          {/* Activity + Identifier status */}
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2 docid-panel p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-docid-muted">Atividade (últimos 14 dias)</h2>
                  <p className="text-xs text-docid-muted">Identificadores gerados e documentos associados por dia.</p>
                </div>
                <StatusChip tone={totalIdentifiers > 0 ? "success" : "neutral"}>
                  {totalIdentifiers} no total
                </StatusChip>
              </div>
              <ActivityChart data={stats.activity || []} />
            </div>

            <div className="docid-panel p-5">
              <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-docid-muted">Estado dos identificadores</h2>
              <div className="space-y-3">
                {Object.entries(stats.identifiers.byStatus || {}).length === 0 ? (
                  <p className="text-sm text-docid-muted">Nenhum identificador registado.</p>
                ) : (
                  <>
                    {Object.entries(stats.identifiers.byStatus).map(([status, count]) => {
                      const Icon = STATUS_ICONS[status] || Hash;
                      const pct = totalIdentifiers > 0 ? Math.round((count / totalIdentifiers) * 100) : 0;
                      return (
                        <div key={status} className="group">
                          <div className="mb-1.5 flex items-center justify-between text-sm">
                            <span className="flex items-center gap-2 text-docid-text">
                              <Icon className={`h-4 w-4 ${STATUS_TONES[status] || "text-docid-muted"}`} />
                              {STATUS_LABELS[status] || "Outro"}
                            </span>
                            <span className="font-semibold text-docid-text">{count}</span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-docid-surface-high">
                            <div
                              className={`h-full rounded-full transition-all ${STATUS_TONES[status] || "bg-docid-muted"}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="text-xs text-docid-muted">{pct}%</span>
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Recent docs */}
          <div className="docid-panel p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-docid-muted">Documentos recentes</h2>
                <p className="text-xs text-docid-muted">Últimos documentos enviados à organização.</p>
              </div>
              <Link
                to="/documentos"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-docid-link hover:underline"
              >
                Ver todos <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            {recentDocs.length === 0 ? (
              <EmptyState bare>Nenhum documento recente.</EmptyState>
            ) : (
              <div className="space-y-2">
                {recentDocs.map((d) => (
                  <div key={d.id} className="flex items-center justify-between gap-3 rounded-lg border border-docid-border bg-docid-surface-low p-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-docid-text truncate">{d.filename}</p>
                      <p className="text-xs text-docid-muted truncate">
                        {d.uploadedBy ?? "—"} · {new Date(d.createdAt).toLocaleDateString("pt-AO")}
                      </p>
                    </div>
                    <StatusChip
                      tone={d.status === "active" ? "success" : d.status === "draft" ? "neutral" : "info"}
                    >
                      {STATUS_LABELS[d.status] ?? d.status}
                    </StatusChip>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Top categories */}
          <div className="docid-panel p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-docid-muted">
                Top categorias {stats.identifiers.byCategory.length > 0 && `(${stats.identifiers.byCategory.length})`}
              </h2>
            </div>
            {stats.identifiers.byCategory.length === 0 ? (
              <p className="text-sm text-docid-muted">Nenhuma categoria registada.</p>
            ) : (
              <div className="space-y-2">
                {stats.identifiers.byCategory.map((cat) => {
                  const pct = totalIdentifiers > 0 ? Math.round((cat.cnt / totalIdentifiers) * 100) : 0;
                  return (
                    <div key={cat.category} className="flex items-center gap-3">
                      <span className="w-24 shrink-0 truncate text-sm text-docid-text">{cat.category}</span>
                      <div className="flex-1 h-2 overflow-hidden rounded-full bg-docid-surface-high">
                        <div className="h-full rounded-full bg-docid-primary-soft" style={{ width: `${Math.max(pct, 2)}%` }} />
                      </div>
                      <span className="w-12 shrink-0 text-right text-sm font-semibold text-docid-text">{cat.cnt}</span>
                      <span className="w-10 shrink-0 text-right text-xs text-docid-muted">{pct}%</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Offline queue summary */}
          <div className="docid-panel p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className={`flex h-10 w-10 items-center justify-center rounded-lg bg-docid-surface-highest ${queueOnline ? "text-docid-secondary" : "text-docid-error"}`}>
                  {queueOnline ? <Upload className="h-5 w-5" /> : <CloudOff className="h-5 w-5" />}
                </div>
                <div>
                  <p className="text-sm font-semibold text-docid-text">Fila offline</p>
                  <p className="text-xs text-docid-muted">
                    {queueOnline ? "Sincronizado com o servidor" : "Sem ligação — envios em fila"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${queuePending === 0 ? "bg-docid-secondary/10 text-docid-secondary" : "bg-docid-error/10 text-docid-error"}`}>
                  {queuePending} pendente{queuePending !== 1 ? "s" : ""}
                </span>
                <button
                  onClick={() => setQueuePanelOpen(true)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-docid-link hover:underline"
                >
                  Ver fila <ArrowRight className="h-3.5 w-3.5 ml-1" />
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

interface ActivityPoint { date: string; identifiers: number; documents: number; }

const CHART_HEIGHT = 160;
const CHART_PAD = { top: 12, right: 8, bottom: 4, left: 28 };
// "2026-11-30" → "30/11", como se lê em Angola e em Portugal.
const dayMonth = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

// Topo do eixo vertical: um valor redondo e par, para a marca do meio ser inteira.
function niceMax(v: number): number {
  if (v <= 4) return 4;
  const mag = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 4, 6, 8, 10]) if (m * mag >= v) return m * mag;
  return 10 * mag;
}

function ActivityChart({ data }: { data: ActivityPoint[] }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (data.length === 0) {
    return <p className="text-sm text-docid-muted">Sem dados de atividade.</p>;
  }

  const max = niceMax(Math.max(1, ...data.map(d => Math.max(d.identifiers, d.documents))));
  const innerW = Math.max(0, width - CHART_PAD.left - CHART_PAD.right);
  const innerH = CHART_HEIGHT - CHART_PAD.top - CHART_PAD.bottom;
  const x = (i: number) => CHART_PAD.left + (data.length === 1 ? innerW / 2 : (i * innerW) / (data.length - 1));
  const y = (v: number) => CHART_PAD.top + innerH - (v / max) * innerH;
  const path = (key: "identifiers" | "documents") =>
    data.map((d, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(d[key]).toFixed(1)}`).join(" ");
  const area = `${path("identifiers")} L${x(data.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(data.length / 7);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const rel = e.clientX - r.left - CHART_PAD.left;
    const i = data.length === 1 ? 0 : Math.round((rel / Math.max(1, innerW)) * (data.length - 1));
    setHover(Math.min(data.length - 1, Math.max(0, i)));
  };

  const h = hover !== null ? data[hover] : null;

  return (
    <div>
      <div ref={wrap} className="relative" style={{ height: CHART_HEIGHT }} data-testid="activity-chart">
        {width > 0 && (
          <svg width={width} height={CHART_HEIGHT} className="block overflow-visible" onMouseMove={onMove} onMouseLeave={() => setHover(null)}
            role="img" aria-label={`Atividade dos últimos ${data.length} dias`}>
            {ticks.map(t => (
              <g key={t}>
                <line x1={CHART_PAD.left} x2={width - CHART_PAD.right} y1={y(t)} y2={y(t)} className="stroke-docid-border" strokeDasharray={t === 0 ? undefined : "3 4"} />
                <text x={CHART_PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-docid-muted text-[11px] tabular-nums">{Number.isInteger(t) ? t : t.toFixed(1)}</text>
              </g>
            ))}
            <path d={area} className="fill-docid-secondary/10" />
            <path d={path("documents")} fill="none" className="stroke-docid-primary-soft" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            <path d={path("identifiers")} fill="none" className="stroke-docid-secondary" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {hover !== null && h && (
              <g>
                <line x1={x(hover)} x2={x(hover)} y1={CHART_PAD.top} y2={y(0)} className="stroke-docid-muted/50" />
                <circle cx={x(hover)} cy={y(h.documents)} r={4} className="fill-docid-surface stroke-docid-primary-soft" strokeWidth={2} />
                <circle cx={x(hover)} cy={y(h.identifiers)} r={4} className="fill-docid-surface stroke-docid-secondary" strokeWidth={2} />
              </g>
            )}
          </svg>
        )}
        {hover !== null && h && (
          <div className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border border-docid-border bg-docid-surface-highest px-2 py-1 text-xs text-docid-text shadow"
            style={{ left: Math.min(Math.max(x(hover), 70), width - 70) }}>
            <span className="font-medium">{dayMonth(h.date)}</span>
            <span className="ml-2 text-docid-secondary">{plural(h.identifiers, "identificador", "identificadores")}</span>
            <span className="ml-2 text-docid-primary-soft">{plural(h.documents, "documento", "documentos")}</span>
          </div>
        )}
      </div>
      <div className="relative mt-1 h-4">
        {data.map((d, i) => (i % labelEvery === 0 || i === data.length - 1) && width > 0 && (i === data.length - 1 ? true : data.length - 1 - i >= labelEvery / 2) ? (
          <span key={d.date} className="absolute -translate-x-1/2 text-xs tabular-nums text-docid-muted" style={{ left: x(i) }}>{dayMonth(d.date)}</span>
        ) : null)}
      </div>
      <div className="mt-3 flex items-center gap-4 text-xs text-docid-muted">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded-full bg-docid-secondary" /> Identificadores</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded-full bg-docid-primary-soft" /> Documentos</span>
      </div>
    </div>
  );
}

// Botão "Novo" do Dashboard: as três coisas que se criam no DocID.
const NEW_ITEMS = [
  { label: "Gerar identificador", hint: "Número único para um documento", icon: Fingerprint, to: "/identificadores?novo=1" },
  { label: "Anexar documento", hint: "PDF, Word ou imagem do computador", icon: Upload, to: "/documentos?anexar=1" },
  ...(IS_WEB ? [] : [{ label: "Digitalizar", hint: "Do scanner ligado a este computador", icon: Scan, to: "/digitalizar" }]),
];

function NewMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen(o => !o)} aria-haspopup="menu" aria-expanded={open} data-testid="dashboard-new" className="docid-button-primary text-sm">
        <Plus className="h-4 w-4" /> Novo
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-40 mt-2 w-72 rounded-xl border border-docid-border bg-docid-surface p-1.5 shadow-xl shadow-black/20">
          {NEW_ITEMS.map(item => (
            <button key={item.to} type="button" role="menuitem" onClick={() => { setOpen(false); navigate(item.to); }} className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition hover:bg-docid-surface-high focus-visible:bg-docid-surface-high focus-visible:outline-none">
              <item.icon className="mt-0.5 h-4 w-4 shrink-0 text-docid-link" />
              <span><span className="block text-sm font-medium text-docid-text">{item.label}</span><span className="block text-xs text-docid-muted">{item.hint}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
