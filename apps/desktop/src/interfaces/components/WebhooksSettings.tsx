import { useCallback, useEffect, useState } from "react";
import { Copy, Check, Plug, Plus, Send, Trash2 } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { useAuthStore } from "../stores/authStore";
import { StatusChip, askConfirm } from "./docid-ui";

/**
 * Configurações → Integrações (administradores): webhooks de saída (0058).
 * Um endereço recebe um POST quando algo acontece. Cada entrega leva um HMAC-SHA256.
 */
interface Endpoint {
  id: string; url: string; description: string | null; events: string[]; active: boolean;
  secretPrefix: string; createdAt: string; lastSuccessAt: string | null; lastFailureAt: string | null;
}
interface Delivery {
  id: string; endpointId: string; event: string; status: "pending" | "delivered" | "failed";
  attempts: number; responseStatus: number | null; error: string | null; createdAt: string; deliveredAt: string | null;
}

const EVENTS: Array<{ value: string; label: string }> = [
  { value: "signature.completed", label: "Assinatura concluída" },
  { value: "signature.declined", label: "Assinatura recusada" },
  { value: "workflow.approved", label: "Fluxo aprovado" },
  { value: "workflow.rejected", label: "Fluxo recusado" },
  { value: "retention.deleted", label: "Documento eliminado pela retenção" },
  { value: "document.created", label: "Documento novo" },
  { value: "document.shared", label: "Documento partilhado" },
];

const STATUS: Record<string, { label: string; tone: "neutral" | "success" | "warning" | "error" }> = {
  pending: { label: "À espera", tone: "warning" },
  delivered: { label: "Entregue", tone: "success" },
  failed: { label: "Falhou", tone: "error" },
};

export default function WebhooksSettings() {
  const isAdmin = useAuthStore(s => s.user?.roles?.includes("ORG_ADMIN")) ?? false;
  const [endpoints, setEndpoints] = useState<Endpoint[] | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [secret, setSecret] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState({ url: "", description: "", events: [] as string[] });

  const load = useCallback(async () => {
    try {
      const [e, d] = await Promise.all([
        api.get<{ data: Endpoint[] }>("/webhooks"),
        api.get<{ data: Delivery[] }>("/webhooks/deliveries?limit=10"),
      ]);
      setEndpoints(e.data || []);
      setDeliveries(d.data || []);
    } catch (err) {
      setError(mapError(err, "Não foi possível carregar os webhooks."));
      setEndpoints([]);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, fn: () => Promise<void>, failMsg: string) => {
    setBusy(key); setError(""); setNotice("");
    try { await fn(); await load(); } catch (err) { setError(mapError(err, failMsg)); } finally { setBusy(""); }
  };

  const create = () => run("create", async () => {
    const r = await api.post<{ data: { secret: string } }>("/webhooks", {
      url: form.url.trim(),
      description: form.description.trim() || undefined,
      events: form.events,
    });
    setSecret(r.data.secret);
    setForm({ url: "", description: "", events: [] });
    setNotice("Webhook criado. Copie o segredo: não volta a aparecer.");
  }, "Não foi possível criar o webhook.");

  const test = (e: Endpoint) => run(`test-${e.id}`, async () => {
    await api.post(`/webhooks/${e.id}/test`, {});
    setNotice("Pedido de teste na fila. O envio sai no próximo minuto.");
  }, "Não foi possível enviar o teste.");

  const remove = async (e: Endpoint) => {
    if (!(await askConfirm({
      title: "Apagar este webhook?",
      message: "Deixa de receber eventos. As entregas já feitas ficam no histórico.",
      confirmLabel: "Apagar", danger: true,
    }))) return;
    await run(`del-${e.id}`, async () => { await api.delete(`/webhooks/${e.id}`); setNotice("Webhook apagado."); },
      "Não foi possível apagar o webhook.");
  };

  const toggleEvent = (value: string) =>
    setForm(f => ({ ...f, events: f.events.includes(value) ? f.events.filter(x => x !== value) : [...f.events, value] }));

  if (!isAdmin) return <p className="text-sm text-docid-muted">Só um administrador configura os webhooks.</p>;

  return (
    <div className="docid-panel space-y-4 p-5" data-testid="webhooks-settings">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><Plug className="h-4 w-4" /> Webhooks</h3>
        <p className="mt-1 text-xs text-docid-muted">
          O DocID faz um POST para o seu sistema quando algo acontece. O corpo vai assinado com HMAC-SHA256 no
          cabeçalho <code>x-docid-signature</code>. Sem eventos escolhidos, recebe todos.
        </p>
      </div>
      {error && <p className="rounded-lg border border-docid-error/30 bg-docid-error/10 p-2 text-xs text-docid-error" role="alert">{error}</p>}
      {notice && <p className="text-xs text-docid-secondary" role="status">{notice}</p>}

      {secret && (
        <div className="rounded-lg border border-docid-secondary/40 bg-docid-secondary/10 p-3 text-xs text-docid-text">
          <p className="font-medium">Segredo do webhook (mostra-se uma vez):</p>
          <div className="mt-1 flex items-center gap-2">
            <code className="break-all font-mono">{secret}</code>
            <button className="docid-button-secondary text-xs" aria-label="Copiar segredo"
              onClick={() => { void navigator.clipboard.writeText(secret); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            </button>
          </div>
          <p className="mt-1 text-docid-muted">Assinatura: HMAC-SHA256 de <code>timestamp + "." + corpo</code>, com o timestamp de <code>x-docid-timestamp</code>.</p>
        </div>
      )}

      {endpoints === null ? <p className="text-sm text-docid-muted">A carregar…</p>
        : endpoints.length === 0 ? <p className="text-sm text-docid-muted">Ainda não há webhooks.</p>
        : (
          <ul className="divide-y divide-docid-border rounded-lg border border-docid-border">
            {endpoints.map(e => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate font-mono text-xs text-docid-text">{e.url}</p>
                  <p className="text-[11px] text-docid-muted">
                    {e.description ? `${e.description} · ` : ""}
                    {e.events.length ? e.events.join(", ") : "todos os eventos"} · segredo {e.secretPrefix}…
                    {e.lastSuccessAt ? ` · último envio em ${new Date(e.lastSuccessAt).toLocaleString("pt-AO")}` : ""}
                    {e.lastFailureAt ? ` · última falha em ${new Date(e.lastFailureAt).toLocaleString("pt-AO")}` : ""}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => void test(e)} disabled={busy === `test-${e.id}`} className="docid-button-secondary text-xs">
                    <Send className="h-3.5 w-3.5" /> Testar
                  </button>
                  <button onClick={() => void remove(e)} disabled={busy === `del-${e.id}`}
                    className="docid-button-secondary text-xs text-docid-error" aria-label={`Apagar ${e.url}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-docid-muted">Endereço (https)
            <input value={form.url} onChange={ev => setForm(f => ({ ...f, url: ev.target.value }))} className="docid-input mt-1 w-72 text-sm" placeholder="https://sistema.empresa.ao/docid" />
          </label>
          <label className="text-xs text-docid-muted">Descrição
            <input value={form.description} onChange={ev => setForm(f => ({ ...f, description: ev.target.value }))} maxLength={200} className="docid-input mt-1 w-52 text-sm" placeholder="Sistema contabilístico" />
          </label>
          <button onClick={() => void create()} disabled={busy === "create" || !form.url.trim()} className="docid-button-primary text-xs">
            <Plus className="h-3.5 w-3.5" /> Criar webhook
          </button>
        </div>
        <div className="flex flex-wrap gap-3">
          {EVENTS.map(ev => (
            <label key={ev.value} className="flex items-center gap-1.5 text-xs text-docid-text">
              <input type="checkbox" checked={form.events.includes(ev.value)} onChange={() => toggleEvent(ev.value)} />
              {ev.label}
            </label>
          ))}
        </div>
      </div>

      {deliveries.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-docid-muted">Últimas entregas</p>
          <ul className="space-y-1 text-[11px] text-docid-muted">
            {deliveries.map(d => {
              const meta = STATUS[d.status] ?? STATUS.pending;
              return (
                <li key={d.id} className="flex flex-wrap items-center gap-2">
                  <StatusChip tone={meta.tone}>{meta.label}</StatusChip>
                  <span>{new Date(d.createdAt).toLocaleString("pt-AO")} · {d.event}</span>
                  {d.attempts > 1 && <span>· {d.attempts} tentativas</span>}
                  {d.responseStatus ? <span>· HTTP {d.responseStatus}</span> : null}
                  {d.error && d.status !== "delivered" ? <span className="text-docid-error">· {d.error}</span> : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
