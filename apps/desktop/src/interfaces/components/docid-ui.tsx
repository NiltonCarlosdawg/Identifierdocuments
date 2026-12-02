import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { X, WifiOff, AlertTriangle, ChevronLeft, ChevronRight } from "lucide-react";

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div><h1 className="text-2xl font-semibold tracking-tight text-docid-text">{title}</h1>{description && <p className="mt-1 text-sm text-docid-muted">{description}</p>}</div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function MetricCard({ label, value, icon: Icon, accent = "text-docid-primary-soft", badge }: { label: string; value: ReactNode; icon: ComponentType<{ className?: string }>; accent?: string; badge?: string }) {
  return (
    <div className="docid-panel p-5">
      <div className="mb-4 flex items-center justify-between">
        <div className={`rounded-lg bg-docid-surface-high p-2 ${accent}`}><Icon className="h-5 w-5" /></div>
        {badge && <span className="rounded-full border border-docid-border px-2 py-0.5 text-xs text-docid-muted">{badge}</span>}
      </div>
      <p className="text-sm text-docid-muted">{label}</p>
      <p className="mt-1 text-3xl font-semibold text-docid-text">{value}</p>
    </div>
  );
}

// Separadores de uma página (um só estilo em toda a app): sublinhado no activo, contador opcional.
export interface TabItem<T extends string> { value: T; label: ReactNode; count?: number; countTone?: "neutral" | "warning" | "error"; icon?: ComponentType<{ className?: string }> }
export function Tabs<T extends string>({ value, onChange, items, label, className = "" }: { value: T; onChange: (v: T) => void; items: TabItem<T>[]; label: string; className?: string }) {
  const countCls = { neutral: "bg-docid-surface-high text-docid-text", warning: "bg-docid-tertiary text-docid-on-tertiary", error: "bg-docid-error text-docid-on-error" };
  return (
    <div role="tablist" aria-label={label} className={`-mx-4 flex gap-1 overflow-x-auto border-b border-docid-border px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 ${className}`}>
      {items.map(item => {
        const active = item.value === value;
        return (
          <button key={item.value} type="button" role="tab" aria-selected={active} onClick={() => onChange(item.value)}
            className={`-mb-px inline-flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition ${active ? "border-docid-primary text-docid-link" : "border-transparent text-docid-muted hover:text-docid-text"}`}>
            {item.icon && <item.icon className="h-4 w-4" />}
            {item.label}
            {item.count !== undefined && item.count > 0 && <span className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold tabular-nums ${countCls[item.countTone ?? "neutral"]}`}>{item.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function StatusChip({ children, tone = "neutral" }: { children: ReactNode; tone?: "success" | "warning" | "error" | "info" | "neutral" }) {
  const tones = { success: "border-docid-secondary/30 bg-docid-secondary/10 text-docid-secondary", warning: "border-docid-tertiary/30 bg-docid-tertiary/10 text-docid-tertiary", error: "border-docid-error/30 bg-docid-error/10 text-docid-error", info: "border-docid-primary-soft/30 bg-docid-primary/15 text-docid-primary-soft", neutral: "border-docid-border bg-docid-surface-high text-docid-muted" };
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

/** Estado vazio. `bare` dentro de um painel que já tem moldura (evita cartão dentro de cartão). */
export function EmptyState({ children, bare = false }: { children: ReactNode; bare?: boolean }) {
  return <div className={`flex min-h-40 items-center justify-center p-8 text-center text-sm text-docid-muted ${bare ? "rounded-lg bg-docid-surface-low" : "docid-panel"}`}>{children}</div>;
}

const modalStack: object[] = [];

export function Modal({ title, children, footer, onClose, maxWidth = "max-w-2xl" }: { title: string; children: ReactNode; footer?: ReactNode; onClose: () => void; maxWidth?: string }) {
  // Esc fecha a janela de cima (uma confirmação aberta sobre outra janela fecha só a confirmação).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const token = {};
    modalStack.push(token);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && modalStack[modalStack.length - 1] === token) closeRef.current(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); modalStack.splice(modalStack.indexOf(token), 1); };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-6" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`docid-panel max-h-[92dvh] w-full overflow-hidden rounded-b-none sm:max-h-[90vh] sm:rounded-b-xl ${maxWidth}`}>
        <div className="flex items-center justify-between border-b border-docid-border bg-docid-surface-high/60 px-4 py-3 sm:px-6 sm:py-4">
          <h2 className="text-lg font-semibold text-docid-text">{title}</h2>
          <button onClick={onClose} aria-label="Fechar" className="rounded-lg p-2 text-docid-muted transition hover:bg-docid-surface-high hover:text-docid-text"><X className="h-4 w-4" /></button>
        </div>
        <div className="max-h-[calc(92dvh-9rem)] overflow-y-auto p-4 sm:max-h-[calc(90vh-9rem)] sm:p-6">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-3 border-t border-docid-border bg-docid-surface-high/50 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4">{footer}</div>}
      </div>
    </div>
  );
}

/** Rodapé de uma lista: total e, quando há mais de uma página, anterior/seguinte. */
export function Pagination({ totalLabel, page, pageSize, total, onPage }: { totalLabel: string; page: number; pageSize: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-docid-border px-4 py-3 text-sm text-docid-muted" data-testid="pagination">
      <span>{totalLabel}</span>
      {pages > 1 && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Página anterior" className="docid-button-secondary px-2.5 py-1.5"><ChevronLeft className="h-4 w-4" /></button>
          <span className="tabular-nums">Página {page} de {pages}</span>
          <button type="button" onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="Página seguinte" className="docid-button-secondary px-2.5 py-1.5"><ChevronRight className="h-4 w-4" /></button>
        </div>
      )}
    </div>
  );
}

export function OfflineNotice({ cachedAt, onRetry }: { cachedAt: string | null; onRetry: () => void }) {
  return (
    <div className="mb-4 flex items-center gap-2 rounded-lg border border-docid-tertiary/30 bg-docid-tertiary/10 px-4 py-3 text-sm text-docid-tertiary">
      <WifiOff className="h-4 w-4 shrink-0" />
      <span>
        Sem ligação ao servidor — a mostrar dados guardados
        {cachedAt ? ` de ${new Date(cachedAt).toLocaleString("pt-AO")}` : ""}.
      </span>
      <button onClick={onRetry} className="ml-auto shrink-0 underline">Tentar novamente</button>
    </div>
  );
}

// Confirmação antes de ações que não se desfazem (substitui o confirm() do browser).
// Uso: if (!(await askConfirm({ title, message, confirmLabel, danger: true }))) return;
export interface ConfirmOptions { title: string; message: ReactNode; confirmLabel: string; cancelLabel?: string; danger?: boolean }
type PendingConfirm = ConfirmOptions & { resolve: (ok: boolean) => void };
let showConfirm: ((c: PendingConfirm) => void) | null = null;

export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise(resolve => {
    if (!showConfirm) { resolve(window.confirm(typeof options.message === "string" ? options.message : options.title)); return; }
    showConfirm({ ...options, resolve });
  });
}

/** Montado uma vez (Layout): mostra os pedidos de askConfirm. */
export function ConfirmHost() {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  useEffect(() => { showConfirm = setPending; return () => { showConfirm = null; }; }, []);
  if (!pending) return null;
  const close = (ok: boolean) => { pending.resolve(ok); setPending(null); };
  return (
    <Modal
      title={pending.title}
      onClose={() => close(false)}
      maxWidth="max-w-md"
      footer={<>
        <button type="button" onClick={() => close(false)} className="docid-button-secondary">{pending.cancelLabel ?? "Voltar"}</button>
        <button type="button" autoFocus onClick={() => close(true)} data-testid="confirm-accept" className={pending.danger ? "docid-button-primary bg-docid-error text-docid-on-error" : "docid-button-primary"}>{pending.confirmLabel}</button>
      </>}
    >
      <div className="flex gap-3 text-sm text-docid-text">
        {pending.danger && <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-docid-error" />}
        <div className="space-y-2 leading-relaxed">{pending.message}</div>
      </div>
    </Modal>
  );
}
