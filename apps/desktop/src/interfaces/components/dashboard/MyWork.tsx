import { useState, type ComponentType, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, CalendarClock, Check, CheckSquare, Copy, Fingerprint, Paperclip } from "lucide-react";
import { api } from "../../../infrastructure/di/container";
import { useOfflineCache } from "../../hooks/useOfflineCache";
import { StatusChip } from "../docid-ui";
import { validityLabel } from "../../../shared/documentFields";
import { plural } from "../../../shared/helpers/plural";

/** Identificador do /dashboard/me. */
interface WorkItem { id: string; identifier: string; status: string; issuedTo: string | null; createdAt: string; categoryName: string | null }
interface MyWorkData { recent: WorkItem[]; toAttach: { total: number; items: WorkItem[] } }
interface ExpiringDoc { id: string; identifier: { identifier: string; validUntil: string | null; counterparty: string | null; issuedTo: string | null } | null; filename: string | null }
export interface PendingApproval { id: string; requestedAt: string; sector: { name: string } | null; document: { id: string; identifier: { identifier: string } | null } | null }

function Panel({ title, icon: Icon, count, link, children, testId }: { title: string; icon: ComponentType<{ className?: string }>; count?: number; link?: { to: string; label: string }; children: ReactNode; testId: string }) {
  return (
    <section className="docid-panel flex flex-col p-5" data-testid={testId} aria-label={title}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-docid-text">
          <Icon className="h-4 w-4 text-docid-muted" />{title}
          {count !== undefined && count > 0 && <span className="rounded-full bg-docid-surface-high px-2 py-0.5 text-xs font-semibold tabular-nums text-docid-text">{count}</span>}
        </h2>
        {link && <Link to={link.to} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-docid-link hover:underline">{link.label} <ArrowRight className="h-3.5 w-3.5" /></Link>}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-lg bg-docid-surface-low px-3 py-4 text-sm text-docid-muted">{children}</p>;
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" title="Copiar" aria-label={`Copiar ${text}`}
      onClick={() => { void navigator.clipboard?.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); }}
      className="rounded-md p-1.5 text-docid-muted transition hover:bg-docid-surface-high hover:text-docid-text">
      {done ? <Check className="h-4 w-4 text-docid-secondary" /> : <Copy className="h-4 w-4" />}
    </button>
  );
}

function IdentifierLine({ item, attach }: { item: WorkItem; attach?: boolean }) {
  return (
    <li className="flex items-center gap-2 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-sm font-medium text-docid-text">{item.identifier}</p>
        <p className="truncate text-xs text-docid-muted">{[item.categoryName, item.issuedTo].filter(Boolean).join(" · ") || "—"}</p>
      </div>
      <CopyButton text={item.identifier} />
      {attach && (
        <Link to={`/documentos?anexar=1&identifier=${encodeURIComponent(item.identifier)}`} className="docid-button-secondary px-2.5 py-1.5 text-xs" aria-label={`Anexar documento a ${item.identifier}`}>
          <Paperclip className="h-3.5 w-3.5" /> Anexar
        </Link>
      )}
    </li>
  );
}

/**
 * Dashboard: o trabalho de quem entra, antes dos números da organização. O que falta anexar,
 * o que está a expirar, o que espera pela sua decisão e os números que gerou há pouco.
 */
export default function MyWork({ approvals, canApprove }: { approvals: PendingApproval[]; canApprove: boolean }) {
  const [work, setWork] = useState<MyWorkData | null>(null);
  const [expiring, setExpiring] = useState<{ items: ExpiringDoc[]; total: number } | null>(null);

  useOfflineCache<MyWorkData>({
    endpoint: "/dashboard/me",
    fetcher: async () => (await api.get<{ data: MyWorkData }>("/dashboard/me")).data,
    onData: setWork,
  });
  useOfflineCache<{ items: ExpiringDoc[]; total: number }>({
    endpoint: "/documents",
    params: "validity=expiring&limit=5",
    fetcher: async () => {
      const r = await api.get<{ data: ExpiringDoc[]; meta: { total: number } }>("/documents?validity=expiring&page=1&limit=5");
      return { items: r.data || [], total: r.meta?.total ?? 0 };
    },
    onData: setExpiring,
  });

  const toAttach = work?.toAttach;
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="my-work">
      <Panel title="Por anexar" icon={Paperclip} count={toAttach?.total} testId="work-to-attach"
        link={toAttach && toAttach.total > toAttach.items.length ? { to: "/identificadores", label: "Ver todos" } : undefined}>
        {!toAttach ? <Empty>A carregar…</Empty> : toAttach.items.length === 0
          ? <Empty>Todos os números que gerou já têm documento.</Empty>
          : <ul className="divide-y divide-docid-border">{toAttach.items.map(i => <IdentifierLine key={i.id} item={i} attach />)}</ul>}
      </Panel>

      <Panel title="A expirar nos próximos 30 dias" icon={CalendarClock} count={expiring?.total} testId="work-expiring"
        link={expiring && expiring.total > 0 ? { to: "/documentos?validity=expiring", label: "Ver todos" } : undefined}>
        {!expiring ? <Empty>A carregar…</Empty> : expiring.items.length === 0
          ? <Empty>Nenhum documento expira nos próximos 30 dias.</Empty>
          : (
            <ul className="divide-y divide-docid-border">
              {expiring.items.map(d => {
                const v = d.identifier?.validUntil ? validityLabel(d.identifier.validUntil) : null;
                return (
                  <li key={d.id}>
                    <Link to={`/documentos?validity=expiring&doc=${d.id}`} className="flex items-center gap-2 py-2 hover:text-docid-link">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-sm font-medium">{d.identifier?.identifier ?? d.filename}</p>
                        <p className="truncate text-xs text-docid-muted">{d.identifier?.counterparty || d.identifier?.issuedTo || d.filename}</p>
                      </div>
                      {v && <StatusChip tone={v.tone === "expired" ? "error" : "warning"}>{v.text}</StatusChip>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
      </Panel>

      {canApprove && (
        <Panel title="Aguardam a sua decisão" icon={CheckSquare} count={approvals.length} testId="work-approvals"
          link={approvals.length > 0 ? { to: "/aprovacoes", label: "Abrir aprovações" } : undefined}>
          {approvals.length === 0 ? <Empty>Nenhum pedido à espera.</Empty> : (
            <ul className="divide-y divide-docid-border">
              {approvals.slice(0, 5).map(a => (
                <li key={a.id}>
                  <Link to="/aprovacoes" className="flex items-center gap-2 py-2 hover:text-docid-link">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-sm font-medium">{a.document?.identifier?.identifier ?? "Pedido"}</p>
                      <p className="truncate text-xs text-docid-muted">{a.sector?.name ?? "—"} · {new Date(a.requestedAt).toLocaleDateString("pt-AO")}</p>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-docid-muted" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {approvals.length > 5 && <p className="mt-2 text-xs text-docid-muted">{plural(approvals.length, "pedido", "pedidos")} no total.</p>}
        </Panel>
      )}

      <Panel title="Os meus últimos números" icon={Fingerprint} testId="work-recent"
        link={{ to: "/identificadores?novo=1", label: "Gerar novo" }}>
        {!work ? <Empty>A carregar…</Empty> : work.recent.length === 0
          ? <Empty>Ainda não gerou nenhum identificador.</Empty>
          : <ul className="divide-y divide-docid-border">{work.recent.map(i => <IdentifierLine key={i.id} item={i} attach={i.status === "active"} />)}</ul>}
      </Panel>
    </div>
  );
}
