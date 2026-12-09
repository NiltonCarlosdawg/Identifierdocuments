import { useCallback, useEffect, useState } from "react";
import { Inbox, Plus, Copy, Check } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { useAuthStore } from "../stores/authStore";

/**
 * Configurações → Organização: captura por e-mail (0055). Cria a caixa, mostra o segredo uma vez
 * e as regras que decidem a categoria de cada remetente.
 */
interface Account { id: string; name: string; address: string; secretPrefix: string; defaultCategoryId: string | null; categoryName: string | null; active: boolean; lastReceivedAt: string | null }
interface Rule { id: string; accountId: string; name: string; senderContains: string | null; subjectContains: string | null; categoryId: string; categoryName: string | null }
interface Message { id: string; fromAddress: string; subject: string | null; status: string; archived: number; attachments: number; createdAt: string }
interface Category { id: string; name: string }

export default function EmailCaptureSettings() {
  const isAdmin = useAuthStore(s => s.user?.roles?.includes("ORG_ADMIN")) ?? false;
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [secret, setSecret] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", address: "", categoryId: "" });
  const [rule, setRule] = useState({ accountId: "", name: "", senderContains: "", subjectContains: "", categoryId: "" });

  const load = useCallback(async () => {
    setError("");
    try {
      const [a, r, m] = await Promise.all([
        api.get<{ data: Account[] }>("/email-capture/accounts"),
        api.get<{ data: Rule[] }>("/email-capture/rules"),
        api.get<{ data: Message[] }>("/email-capture/messages"),
      ]);
      setAccounts(a.data || []); setRules(r.data || []); setMessages((m.data || []).slice(0, 10));
    } catch (err) {
      setError(mapError(err, "Não foi possível carregar a captura por e-mail."));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    api.get<{ data: { groups: Record<string, Category[]> } }>("/categories")
      .then(r => setCategories(Object.values(r.data.groups).flat().sort((a, b) => a.name.localeCompare(b.name, "pt"))))
      .catch(() => {});
  }, []);

  const createAccount = async () => {
    setBusy(true); setError("");
    try {
      const r = await api.post<{ data: { secret: string } }>("/email-capture/accounts", {
        name: form.name.trim() || form.address.trim(), address: form.address.trim(),
        defaultCategoryId: form.categoryId || undefined,
      });
      setSecret(r.data.secret);
      setForm({ name: "", address: "", categoryId: "" });
      await load();
    } catch (err) {
      setError(mapError(err, "Não foi possível criar a caixa."));
    } finally { setBusy(false); }
  };

  const createRule = async () => {
    setBusy(true); setError("");
    try {
      const sender = rule.senderContains.trim();
      const subject = rule.subjectContains.trim();
      await api.post("/email-capture/rules", {
        accountId: rule.accountId, name: rule.name.trim() || sender || subject,
        senderContains: sender || undefined, subjectContains: subject || undefined, categoryId: rule.categoryId,
      });
      setRule({ accountId: rule.accountId, name: "", senderContains: "", subjectContains: "", categoryId: "" });
      await load();
    } catch (err) {
      setError(mapError(err, "Não foi possível criar a regra."));
    } finally { setBusy(false); }
  };

  if (!isAdmin) return <p className="text-sm text-docid-muted">Só um administrador configura a captura por e-mail.</p>;

  return (
    <div className="docid-panel space-y-4 p-5" data-testid="email-capture-settings">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><Inbox className="h-4 w-4" /> Captura por e-mail</h3>
        <p className="mt-1 text-xs text-docid-muted">Uma caixa recebe e-mails do fornecedor (regra de encaminhamento) e arquiva cada anexo como documento novo. As regras escolhem a categoria pelo remetente ou assunto.</p>
      </div>
      {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}

      {secret && (
        <div className="rounded-lg border border-docid-secondary/40 bg-docid-secondary/10 p-3 text-xs text-docid-text">
          <p className="font-medium">Segredo da caixa (mostra-se uma vez):</p>
          <div className="mt-1 flex items-center gap-2">
            <code className="break-all font-mono">{secret}</code>
            <button className="docid-button-secondary text-xs" onClick={() => { void navigator.clipboard.writeText(secret); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            </button>
          </div>
          <p className="mt-1 text-docid-muted">Envie-o no cabeçalho <code>x-docid-email-secret</code> ao configurar o fornecedor.</p>
        </div>
      )}

      {accounts.length > 0 && (
        <ul className="divide-y divide-docid-border rounded-lg border border-docid-border">
          {accounts.map(a => (
            <li key={a.id} className="px-3 py-2.5">
              <p className="text-sm text-docid-text">{a.name} <span className="text-docid-muted">· {a.address}</span></p>
              <p className="text-[11px] text-docid-muted">
                Segredo {a.secretPrefix}… · {a.categoryName || "sem categoria por omissão"} · {a.lastReceivedAt ? `último e-mail em ${new Date(a.lastReceivedAt).toLocaleString("pt-AO")}` : "sem e-mails"}
              </p>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-docid-muted">Nome
          <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="docid-input mt-1 w-40 text-sm" placeholder="Faturas" />
        </label>
        <label className="text-xs text-docid-muted">Endereço
          <input value={form.address} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} className="docid-input mt-1 w-56 text-sm" placeholder="faturas@empresa.ao" />
        </label>
        <label className="text-xs text-docid-muted">Categoria por omissão
          <select value={form.categoryId} onChange={e => setForm(f => ({ ...f, categoryId: e.target.value }))} className="docid-input mt-1 w-48 text-sm">
            <option value="">Sem omissão</option>
            {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <button onClick={() => void createAccount()} disabled={busy || !form.address.trim()} className="docid-button-primary text-xs"><Plus className="h-3.5 w-3.5" /> Criar caixa</button>
      </div>

      {accounts.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-docid-muted">Regras (remetente ou assunto → categoria)</p>
          {rules.length > 0 && (
            <ul className="divide-y divide-docid-border rounded-lg border border-docid-border">
              {rules.map(r => (
                <li key={r.id} className="px-3 py-2 text-xs text-docid-text">
                  {r.name} · {r.senderContains && `remetente contém "${r.senderContains}"`}{r.senderContains && r.subjectContains ? " e " : ""}{r.subjectContains && `assunto contém "${r.subjectContains}"`} → {r.categoryName}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-docid-muted">Caixa
              <select value={rule.accountId} onChange={e => setRule(r => ({ ...r, accountId: e.target.value }))} className="docid-input mt-1 w-44 text-sm">
                <option value="">Escolher…</option>
                {accounts.map(a => <option key={a.id} value={a.id}>{a.address}</option>)}
              </select>
            </label>
            <label className="text-xs text-docid-muted">Remetente contém
              <input value={rule.senderContains} onChange={e => setRule(r => ({ ...r, senderContains: e.target.value }))} className="docid-input mt-1 w-44 text-sm" placeholder="fornecedor.ao" />
            </label>
            <label className="text-xs text-docid-muted">Assunto contém
              <input value={rule.subjectContains} onChange={e => setRule(r => ({ ...r, subjectContains: e.target.value }))} className="docid-input mt-1 w-44 text-sm" placeholder="Fatura" />
            </label>
            <label className="text-xs text-docid-muted">Categoria
              <select value={rule.categoryId} onChange={e => setRule(r => ({ ...r, categoryId: e.target.value }))} className="docid-input mt-1 w-44 text-sm">
                <option value="">Escolher…</option>
                {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <button onClick={() => void createRule()}
              disabled={busy || !rule.accountId || !rule.categoryId || (!rule.senderContains.trim() && !rule.subjectContains.trim())}
              className="docid-button-secondary text-xs">Adicionar regra</button>
          </div>
        </div>
      )}

      {messages.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-docid-muted">Últimos e-mails</p>
          <ul className="space-y-1 text-[11px] text-docid-muted">
            {messages.map(m => (
              <li key={m.id}>{new Date(m.createdAt).toLocaleString("pt-AO")} · {m.fromAddress} · {m.subject || "(sem assunto)"} · {m.archived}/{m.attachments} anexos {m.status !== "archived" ? `(${m.status})` : ""}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
