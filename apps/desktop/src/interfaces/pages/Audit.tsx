import { useState, useEffect } from "react";
import { plural } from "../../shared/helpers/plural";
import { api } from "../../infrastructure/di/container";
import { PageHeader, EmptyState, OfflineNotice, Pagination } from "../components/docid-ui";
import { useOfflineCache } from "../hooks/useOfflineCache";
import { useCachedAux } from "../hooks/useCachedAux";
import { Filter, ChevronDown, ChevronRight, User, Clock, Tag, HardDrive, Info, AlertCircle, AlertTriangle, CheckCircle2 } from "lucide-react";

interface AuditLog {
  id: string;
  userId: string | null;
  userName: string | null;
  action: string;
  resource: string;
  resourceId: string | null;
  metadata: string | null;
  ip: string | null;
  createdAt: string;
}

interface Sector { id: string; name: string; }
interface User { id: string; fullName: string; }

const ACTIONS = ["GENERATE", "QUERY", "CANCEL", "SHARE", "REQUEST_ACCESS", "REVOKE_SHARE", "ATTACH", "ATTACH_FAILED"];
const RESOURCES = ["documents", "identifiers", "sectors", "users", "audit", "roles"];

const RESOURCE_LABELS: Record<string, string> = {
  documents: "Documentos", identifiers: "Identificadores", sectors: "Setores",
  users: "Utilizadores", audit: "Auditoria", roles: "Funções de acesso",
};

function parseMeta(m: string | null): Record<string, any> {
  try { return m ? JSON.parse(m) : {}; } catch { return {}; }
}

function formatNarrative(log: AuditLog, sectorMap: Record<string, string>, userMap: Record<string, string>): string {
  const meta = parseMeta(log.metadata);
  const name = log.userName || "Utilizador desconhecido";

  switch (log.action) {
    case "GENERATE":
      return `${name} gerou o identificador ${meta.identifier || "—"}${meta.category ? ` (${meta.category})` : ""}`;
    case "QUERY":
      return `${name} consultou o identificador ${meta.identifier || "registado"}`;
    case "CANCEL":
      return `${name} cancelou o identificador ${meta.identifier || "—"}${meta.reason ? ` — motivo: ${meta.reason}` : ""}`;
    case "ATTACH":
      return `${name} anexou o ficheiro "${meta.filename || "—"}" ao identificador ${meta.identifier || "—"}`;
    case "ATTACH_FAILED":
      return `${name} tentou anexar "${meta.filename || "—"}", mas o identificador não foi encontrado no ficheiro`;
    case "SHARE": {
      const targetSector = meta.sharedWithSectorId ? sectorMap[meta.sharedWithSectorId] : null;
      const targetUser = meta.sharedWithUserId ? userMap[meta.sharedWithUserId] : null;
      if (targetSector) return `${name} partilhou um documento com o setor ${targetSector}`;
      if (targetUser) return `${name} partilhou um documento com ${targetUser}`;
      return `${name} partilhou um documento`;
    }
    case "REVOKE_SHARE":
      return `${name} revogou uma partilha de documento`;
    case "REQUEST_ACCESS":
      return `${name} solicitou acesso a um documento`;
    default:
      return `${name} realizou uma ação na organização`;
  }
}

function toneIcon(action: string) {
  if (action === "ATTACH_FAILED") return <AlertCircle className="h-4 w-4 text-docid-error" />;
  if (action === "CANCEL" || action === "REVOKE_SHARE") return <AlertTriangle className="h-4 w-4 text-docid-tertiary" />;
  if (action === "GENERATE" || action === "ATTACH" || action === "SHARE") return <CheckCircle2 className="h-4 w-4 text-docid-secondary" />;
  return <Info className="h-4 w-4 text-docid-primary-soft" />;
}

function SkeletonAudit() {
  return (
    <div className="docid-panel p-4 space-y-2">
      <div className="flex items-start gap-3">
        <span className="text-lg leading-none mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="animate-pulse rounded bg-docid-surface-high h-3 w-1/2" />
          <div className="animate-pulse rounded bg-docid-surface-high h-3 w-1/3 mt-1 text-docid-muted" />
        </div>
      </div>
    </div>
  );
}

export default function Audit() {
  const [rows, setRows] = useState<AuditLog[]>([]);
  const [meta, setMeta] = useState({ total: 0, page: 1, limit: 50 });
  const [actionFilter, setActionFilter] = useState("");
  const [resourceFilter, setResourceFilter] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [sectorMap, setSectorMap] = useState<Record<string, string>>({});
  const [userMap, setUserMap] = useState<Record<string, string>>({});

  const fetchAux = useCachedAux();

  useEffect(() => {
    (async () => {
      const sectors = await fetchAux<Sector[]>("/sectors");
      if (sectors) {
        const m: Record<string, string> = {};
        sectors.forEach(s => { m[s.id] = s.name; });
        setSectorMap(m);
      }
      const users = await fetchAux<User[]>("/users");
      if (users) {
        const m: Record<string, string> = {};
        users.forEach(u => { m[u.id] = u.fullName; });
        setUserMap(m);
      }
    })();
  }, [fetchAux]);

  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [actionFilter, resourceFilter]);
  const listParams = (() => {
    const p = new URLSearchParams({ page: String(page), limit: "50" });
    if (actionFilter) p.set("action", actionFilter);
    if (resourceFilter) p.set("resource", resourceFilter);
    return p.toString();
  })();

  const { loading, error, isStale, cachedAt, refresh } = useOfflineCache<{ data: AuditLog[]; meta: { total: number; page: number; limit: number } }>({
    endpoint: "/audit",
    params: listParams,
    fetcher: async () => {
      const res = await api.get<{ data: AuditLog[]; meta: { total: number; page: number; limit: number } }>(`/audit?${listParams}`);
      return { data: res.data || [], meta: res.meta || { total: 0, page: 1, limit: 50 } };
    },
    onData: result => { setRows(result.data); setMeta(result.meta); },
  });

  const actionLabel = (a: string) => ({
    GENERATE: "Gerar", QUERY: "Consultar", CANCEL: "Cancelar",
    SHARE: "Partilhar", REQUEST_ACCESS: "Solicitar Acesso", REVOKE_SHARE: "Revogar Partilha",
    ATTACH: "Anexar", ATTACH_FAILED: "Falha Anexo",
  }[a] ?? "Outra ação");

  return (
    <div className="space-y-6">
      <PageHeader title="Auditoria" description="Registo de todas as ações realizadas na organização" />
      {error && <div className="rounded-lg border border-docid-error/30 bg-docid-error/10 px-4 py-3 text-sm text-docid-error">{error}</div>}
      {isStale && <OfflineNotice cachedAt={cachedAt} onRetry={refresh} />}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 max-w-xs">
          <Filter className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-docid-outline" />
          <select value={actionFilter} onChange={e => setActionFilter(e.target.value)} className="docid-input w-full pl-9 text-sm appearance-none">
            <option value="">Todas as ações</option>
            {ACTIONS.map(a => <option key={a} value={a}>{actionLabel(a)}</option>)}
          </select>
        </div>
        <select value={resourceFilter} onChange={e => setResourceFilter(e.target.value)} className="docid-input w-44 text-sm">
          <option value="">Todos os recursos</option>
          {RESOURCES.map(r => <option key={r} value={r}>{RESOURCE_LABELS[r]}</option>)}
        </select>
        <span className="text-xs text-docid-muted">{plural(meta.total, "registo", "registos")}</span>
      </div>
      <div className="space-y-3">
        {loading ? (
          <div className="grid grid-cols-1 gap-3 p-6">
            {[...Array(4)].map((_, index) => <SkeletonAudit key={index} />)}
          </div>
        ) : rows.length === 0 ? (
          <EmptyState>Nenhum registo de auditoria encontrado.</EmptyState>
        ) : (
          <>
            {rows.map(row => {
              const metaData = parseMeta(row.metadata);
              const narrative = formatNarrative(row, sectorMap, userMap);
              const expanded = expandedId === row.id;
              return (
                <div key={row.id} className="docid-panel p-4 space-y-2">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0">{toneIcon(row.action)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-docid-text leading-relaxed">{narrative}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-docid-muted">
                        <span className="flex items-center gap-1"><Clock className="h-3 w-3" />{new Date(row.createdAt).toLocaleString("pt-AO")}</span>
                                              </div>
                    </div>
                    <button onClick={() => setExpandedId(expanded ? null : row.id)} className="shrink-0 rounded-lg p-1.5 text-docid-muted hover:text-docid-text hover:bg-docid-surface-high transition-colors">
                      {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      <span className="sr-only">{expanded ? "Ocultar" : "Ver"} detalhes</span>
                    </button>
                  </div>
                  {expanded && (
                    <div className="ml-8 mt-2 rounded-lg border border-docid-border bg-docid-surface-low p-3 space-y-2 text-xs">
                      <p className="flex items-center gap-1.5 text-docid-muted font-semibold mb-2"><Info className="h-3 w-3" /> Detalhes do registo</p>
                      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5">
                        <div className="flex items-center gap-1.5"><User className="h-3 w-3 shrink-0 text-docid-outline" /><span className="text-docid-muted">Utilizador:</span><span>{row.userName || "Utilizador desconhecido"}</span></div>
                        <div className="flex items-center gap-1.5"><Tag className="h-3 w-3 shrink-0 text-docid-outline" /><span className="text-docid-muted">Ação:</span><span>{actionLabel(row.action)}</span></div>
                        <div className="flex items-center gap-1.5"><HardDrive className="h-3 w-3 shrink-0 text-docid-outline" /><span className="text-docid-muted">Área:</span><span>{RESOURCE_LABELS[row.resource] ?? "Outra área"}</span></div>
                                                                        <div className="flex items-center gap-1.5"><Clock className="h-3 w-3 shrink-0 text-docid-outline" /><span className="text-docid-muted">Data e hora:</span><span>{new Date(row.createdAt).toLocaleString("pt-AO")}</span></div>
                      </div>
                      {row.metadata && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-docid-muted hover:text-docid-text text-xs font-medium">Mais informações</summary>
                          <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1">
                            {metaData.identifier && <span>Identificador: {metaData.identifier}</span>}
                            {metaData.category && <span>Categoria: {metaData.category}</span>}
                            {metaData.filename && <span>Ficheiro: {metaData.filename}</span>}
                            {metaData.reason && <span>Motivo: {metaData.reason}</span>}
                          </div>
                        </details>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </>
        )}
        <Pagination totalLabel={plural(meta.total, "registo", "registos")} page={meta.page} pageSize={meta.limit} total={meta.total} onPage={setPage} />
      </div>
    </div>
  );
}
