import { useEffect, useState } from "react";
import { CheckCircle2, Copy, ReceiptText } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { useAppConfigStore } from "../stores/configStore";
import { mapError } from "../../shared/errors/mapError";
import { askConfirm, StatusChip } from "./docid-ui";

interface Connection {
  baseUrl: string; hasWebhookSecret: boolean; webhookPath: string; categoryMap: Record<string, string>;
  enabled: boolean; actingUserName: string | null; lastEventAt: string | null; lastError: string | null;
  events: Array<{ id: string; eventType: string; documentCode: string | null; status: string; identifier: string | null; error: string | null; attempts: number; updatedAt: string }>;
}
interface DocType { code: string; label: string; category: string | null }
interface Category { id: string; name: string }

const STATUS: Record<string, { label: string; tone: "success" | "warning" | "error" | "info" | "neutral" }> = {
  archived: { label: "Arquivado", tone: "success" },
  duplicate: { label: "Já arquivado", tone: "neutral" },
  revoked: { label: "Anulado", tone: "warning" },
  ignored: { label: "Ignorado", tone: "neutral" },
  failed: { label: "Falhou", tone: "error" },
  processing: { label: "A processar", tone: "info" },
};
const when = (iso: string | null) => iso ? new Date(iso).toLocaleString("pt-AO", { dateStyle: "short", timeStyle: "short" }) : "—";

/** Ligação pronta ao SuaFatura: cada documento emitido lá fica arquivado no DocID. */
export default function SuaFaturaSettings() {
  const apiBaseUrl = useAppConfigStore(s => s.apiBaseUrl).replace(/\/+$/, "");
  const [conn, setConn] = useState<Connection | null | undefined>(undefined);
  const [types, setTypes] = useState<DocType[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [form, setForm] = useState({ baseUrl: "", apiKey: "", webhookSecret: "", categoryMap: {} as Record<string, string>, enabled: true });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const apply = (c: Connection | null, t: DocType[]) => {
    setConn(c);
    setForm({
      baseUrl: c?.baseUrl ?? "", apiKey: "", webhookSecret: "", enabled: c?.enabled ?? true,
      categoryMap: c?.categoryMap ?? Object.fromEntries(t.filter(x => x.category).map(x => [x.code, x.category!])),
    });
  };
  const load = () => api.get<{ data: Connection | null; types: DocType[] }>("/integrations/suafatura")
    .then(r => { setTypes(r.types); apply(r.data, r.types); })
    .catch(err => { setConn(null); setError(mapError(err, "Não foi possível carregar a ligação ao SuaFatura.")); });
  useEffect(() => {
    void load();
    api.get<{ data: { groups: Record<string, Category[]> } }>("/categories")
      .then(r => setCategories(Object.values(r.data.groups).flat().sort((a, b) => a.name.localeCompare(b.name, "pt"))))
      .catch(() => {});
  }, []);

  const save = async () => {
    setBusy(true); setMsg(""); setError("");
    try {
      const body: Record<string, unknown> = { baseUrl: form.baseUrl, categoryMap: Object.fromEntries(Object.entries(form.categoryMap).filter(([, v]) => v)), enabled: form.enabled };
      if (form.apiKey.trim()) body.apiKey = form.apiKey.trim();
      if (form.webhookSecret.trim()) body.webhookSecret = form.webhookSecret.trim();
      const r = await api.put<{ data: Connection }>("/integrations/suafatura", body);
      apply(r.data, types); setEditing(false);
      setMsg(r.data.hasWebhookSecret ? "Ligação guardada." : "Ligação guardada. Falta o segredo do webhook (passo 3).");
    } catch (err) {
      setError(mapError(err, "Não foi possível guardar a ligação."));
    } finally { setBusy(false); }
  };

  const test = async () => {
    setBusy(true); setMsg(""); setError("");
    try { await api.post("/integrations/suafatura/test", {}); setMsg("O SuaFatura respondeu e a chave tem acesso aos PDFs."); }
    catch (err) { setError(mapError(err, "O SuaFatura não respondeu.")); }
    finally { setBusy(false); }
  };

  const disconnect = async () => {
    if (!(await askConfirm({ title: "Desligar o SuaFatura?", danger: true, confirmLabel: "Desligar", message: "Os documentos já arquivados ficam no DocID. Os novos deixam de chegar até voltar a ligar (o endereço do webhook muda)." }))) return;
    try { await api.delete("/integrations/suafatura"); setMsg(""); await load(); }
    catch (err) { setError(mapError(err, "Não foi possível desligar.")); }
  };

  const webhookUrl = conn ? `${apiBaseUrl}${conn.webhookPath}` : "";
  const showForm = conn === null || editing;
  const ready = conn && conn.hasWebhookSecret && conn.enabled;

  return (
    <div className="docid-panel space-y-4 p-6" data-testid="suafatura-settings">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text">
            <ReceiptText className="h-4 w-4" /> SuaFatura
            {conn && (ready ? <StatusChip tone="success">Ligado</StatusChip> : <StatusChip tone="warning">{conn.enabled ? "Falta o webhook" : "Desativado"}</StatusChip>)}
          </h3>
          <p className="mt-1 text-xs text-docid-muted">
            Cada factura, recibo ou nota emitida no SuaFatura fica arquivada aqui sozinha, com o PDF oficial, um identificador e o cliente.
            Quando um documento é anulado no SuaFatura, o QR de autenticidade passa a mostrá-lo como anulado.
          </p>
        </div>
        {conn && !editing && (
          <div className="flex gap-2">
            <button type="button" onClick={test} disabled={busy} className="docid-button-secondary">Testar ligação</button>
            <button type="button" onClick={() => setEditing(true)} className="docid-button-secondary">Alterar</button>
          </div>
        )}
      </div>

      {conn === undefined ? <p className="text-sm text-docid-muted">A carregar…</p> : showForm ? (
        <div className="space-y-4">
          <ol className="space-y-4 text-sm text-docid-text">
            <li className="space-y-2">
              <p className="font-medium">1. No SuaFatura, em Configuração → Integrações, crie uma chave de API com a permissão "Consultar documentos" (documents:read).</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-docid-muted">Endereço da API do SuaFatura
                  <input value={form.baseUrl} onChange={e => setForm(f => ({ ...f, baseUrl: e.target.value }))} placeholder="https://api.suafatura.ao" className="docid-input mt-1.5 w-full" data-testid="suafatura-url" />
                </label>
                <label className="block text-xs font-semibold text-docid-muted">Chave de API (sf_…)
                  <input value={form.apiKey} onChange={e => setForm(f => ({ ...f, apiKey: e.target.value }))} type="password" autoComplete="off"
                    placeholder={conn ? "Deixe em branco para manter a atual" : "sf_…"} className="docid-input mt-1.5 w-full font-mono" data-testid="suafatura-key" />
                </label>
              </div>
            </li>
            <li className="space-y-2">
              <p className="font-medium">2. Em que categoria fica cada tipo de documento</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {types.map(t => (
                  <label key={t.code} className="flex items-center gap-2 text-xs text-docid-muted">
                    <span className="w-28 shrink-0"><span className="font-mono text-docid-text">{t.code}</span> {t.label}</span>
                    <select value={form.categoryMap[t.code] ?? ""} onChange={e => setForm(f => ({ ...f, categoryMap: { ...f.categoryMap, [t.code]: e.target.value } }))} className="docid-input min-w-0 flex-1 py-1.5 text-xs" aria-label={`Categoria para ${t.label}`}>
                      <option value="">Não arquivar</option>
                      {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </li>
            {conn && (
              <li className="space-y-2">
                <p className="font-medium">3. Segredo do webhook</p>
                <label className="block text-xs font-semibold text-docid-muted">Segredo de assinatura (whsec_…)
                  <input value={form.webhookSecret} onChange={e => setForm(f => ({ ...f, webhookSecret: e.target.value }))} type="password" autoComplete="off"
                    placeholder={conn.hasWebhookSecret ? "Deixe em branco para manter o atual" : "whsec_…"} className="docid-input mt-1.5 w-full max-w-md font-mono" data-testid="suafatura-secret" />
                </label>
              </li>
            )}
            {conn && (
              <li><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.enabled} onChange={e => setForm(f => ({ ...f, enabled: e.target.checked }))} /> Arquivar automaticamente os documentos novos</label></li>
            )}
          </ol>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={save} disabled={busy || !form.baseUrl.trim() || (!conn && !form.apiKey.trim())} className="docid-button-primary" data-testid="suafatura-save">{busy ? "A verificar…" : conn ? "Guardar" : "Ligar ao SuaFatura"}</button>
            {editing && <button type="button" onClick={() => { setEditing(false); apply(conn ?? null, types); }} className="docid-button-secondary">Cancelar</button>}
            {editing && conn && <button type="button" onClick={disconnect} className="docid-button-secondary text-docid-error">Desligar</button>}
          </div>
        </div>
      ) : null}

      {conn && (
        <div className="space-y-2 rounded-lg border border-docid-border bg-docid-surface-low/60 p-4">
          <p className="text-sm font-medium text-docid-text">{conn.hasWebhookSecret ? "Endereço do webhook" : "3. No SuaFatura, registe este webhook e cole aqui o segredo que ele mostrar (whsec_…)"}</p>
          <p className="text-xs text-docid-muted">Configuração → Integrações → Webhooks, com os eventos "documento emitido" e "documento anulado".</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 select-all break-all rounded-md bg-docid-surface-highest px-3 py-2 font-mono text-xs text-docid-text" data-testid="suafatura-webhook-url">{webhookUrl}</code>
            <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(webhookUrl); setCopied(true); } catch { /* copiar à mão */ } }} className="docid-button-secondary">
              {copied ? <><CheckCircle2 className="h-4 w-4 text-docid-secondary" /> Copiado</> : <><Copy className="h-4 w-4" /> Copiar</>}
            </button>
            {!conn.hasWebhookSecret && !editing && <button type="button" onClick={() => setEditing(true)} className="docid-button-primary">Colar o segredo</button>}
          </div>
          <p className="text-xs text-docid-muted">Os documentos ficam arquivados em nome de {conn.actingUserName ?? "quem fez a ligação"}, no setor dessa pessoa.</p>
        </div>
      )}

      {msg && <p className="flex items-center gap-1.5 text-xs text-docid-secondary" role="status"><CheckCircle2 className="h-3.5 w-3.5" />{msg}</p>}
      {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}
      {conn?.lastError && <p className="text-xs text-docid-error" role="alert">Último erro: {conn.lastError} O SuaFatura volta a tentar sozinho durante 24 horas.</p>}

      {conn && conn.events.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold text-docid-muted">Últimos avisos</p>
          <ul className="divide-y divide-docid-border rounded-lg border border-docid-border text-xs" data-testid="suafatura-events">
            {conn.events.map(e => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <StatusChip tone={STATUS[e.status]?.tone ?? "neutral"}>{STATUS[e.status]?.label ?? e.status}</StatusChip>
                <span className="font-medium text-docid-text">{e.documentCode ?? (e.eventType === "ping" ? "Teste do SuaFatura" : e.eventType)}</span>
                {e.identifier && <span className="font-mono text-docid-muted">{e.identifier}</span>}
                {e.error && e.status !== "archived" && <span className="text-docid-muted">{e.error}</span>}
                <span className="ml-auto text-docid-muted">{when(e.updatedAt)}{e.attempts > 1 ? ` · ${e.attempts} tentativas` : ""}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
