import { useEffect, useState } from "react";
import { CheckCircle2, Copy, KeyRound, Plus, ShieldAlert } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { useAppConfigStore } from "../stores/configStore";
import { mapError } from "../../shared/errors/mapError";
import { askConfirm, StatusChip } from "./docid-ui";
import SuaFaturaSettings from "./SuaFaturaSettings";

interface ApiKeyRow {
  id: string; name: string; keyPrefix: string; scopes: string[];
  createdAt: string; lastUsedAt: string | null; revokedAt: string | null; createdByName: string | null;
}
interface ScopeOption { id: string; label: string }

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString("pt-AO", { dateStyle: "short", timeStyle: "short" }) : "nunca";

/**
 * Integrações (administrador): chaves de API para faturadores, ERP, Primavera e automações
 * arquivarem documentos no DocID. A chave só aparece uma vez, ao criar.
 */
export default function IntegrationsSettings() {
  const apiBaseUrl = useAppConfigStore(s => s.apiBaseUrl).replace(/\/+$/, "");
  const [keys, setKeys] = useState<ApiKeyRow[] | null>(null);
  const [scopes, setScopes] = useState<ScopeOption[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string[]>(["documents:write", "documents:read"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newKey, setNewKey] = useState<{ name: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = () => api.get<{ data: ApiKeyRow[]; scopes: ScopeOption[] }>("/integrations/keys")
    .then(r => { setKeys(r.data); setScopes(r.scopes); })
    .catch(err => { setKeys([]); setError(mapError(err, "Não foi possível carregar as chaves de API.")); });
  useEffect(() => { void load(); }, []);

  const create = async () => {
    setBusy(true); setError("");
    try {
      const r = await api.post<{ data: { name: string; key: string } }>("/integrations/keys", { name: name.trim(), scopes: chosen });
      setNewKey({ name: r.data.name, key: r.data.key }); setCopied(false);
      setCreating(false); setName("");
      await load();
    } catch (err) {
      setError(mapError(err, "Não foi possível criar a chave."));
    } finally { setBusy(false); }
  };

  const revoke = async (k: ApiKeyRow) => {
    const ok = await askConfirm({
      title: "Revogar a chave?", danger: true, confirmLabel: "Revogar",
      message: `O programa que usa a chave "${k.name}" deixa de conseguir enviar documentos ao DocID, a partir de agora. Isto não se desfaz: para voltar a ligar, crie uma chave nova.`,
    });
    if (!ok) return;
    try { await api.delete(`/integrations/keys/${k.id}`); await load(); }
    catch (err) { setError(mapError(err, "Não foi possível revogar a chave.")); }
  };

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { /* o texto fica visível para copiar à mão */ }
  };

  const scopeLabel = (id: string) => scopes.find(s => s.id === id)?.label ?? id;
  const active = (keys ?? []).filter(k => !k.revokedAt);
  const revoked = (keys ?? []).filter(k => k.revokedAt);

  return (
    <div className="space-y-6" data-testid="integrations-settings">
      <SuaFaturaSettings />
      <div className="docid-panel space-y-4 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><KeyRound className="h-4 w-4" /> Chaves de API</h3>
            <p className="mt-1 text-xs text-docid-muted">
              Para o seu programa de faturação, ERP ou Primavera arquivar documentos no DocID sozinho: cada documento enviado recebe um identificador
              e fica guardado com o PDF. Crie uma chave para cada programa, para poder cortar um sem afetar os outros.
            </p>
          </div>
          {!creating && <button type="button" onClick={() => { setCreating(true); setError(""); }} className="docid-button-primary" data-testid="integrations-new-key"><Plus className="h-4 w-4" /> Nova chave</button>}
        </div>

        {creating && (
          <div className="space-y-3 rounded-lg border border-docid-border bg-docid-surface-low/60 p-4">
            <label className="block text-xs font-semibold text-docid-muted">
              Nome
              <input value={name} onChange={e => setName(e.target.value)} maxLength={80} autoFocus placeholder="Ex.: SuaFatura, Primavera, n8n" className="docid-input mt-1.5 w-full max-w-sm" data-testid="integrations-key-name" />
            </label>
            <fieldset className="space-y-1.5">
              <legend className="text-xs font-semibold text-docid-muted">O que a chave pode fazer</legend>
              {scopes.map(s => (
                <label key={s.id} className="flex items-center gap-2 text-sm text-docid-text">
                  <input type="checkbox" checked={chosen.includes(s.id)} onChange={e => setChosen(c => e.target.checked ? [...c, s.id] : c.filter(x => x !== s.id))} />
                  {s.label}
                </label>
              ))}
            </fieldset>
            <p className="text-xs text-docid-muted">A chave age em seu nome: os documentos ficam no seu setor e a auditoria regista-os como enviados por si, através desta chave.</p>
            <div className="flex gap-2">
              <button type="button" onClick={create} disabled={busy || name.trim().length < 2 || chosen.length === 0} className="docid-button-primary" data-testid="integrations-create">{busy ? "A criar…" : "Criar chave"}</button>
              <button type="button" onClick={() => setCreating(false)} className="docid-button-secondary">Cancelar</button>
            </div>
          </div>
        )}

        {newKey && (
          <div className="space-y-2 rounded-lg border border-docid-tertiary/50 bg-docid-tertiary/10 p-4" data-testid="integrations-new-key-box">
            <p className="flex items-center gap-2 text-sm font-semibold text-docid-text"><ShieldAlert className="h-4 w-4 text-docid-tertiary" /> Copie a chave "{newKey.name}" agora</p>
            <p className="text-xs text-docid-muted">Por segurança, o DocID não volta a mostrá-la. Cole-a no programa que vai ligar e guarde-a como uma palavra-passe.</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 select-all break-all rounded-md bg-docid-surface-highest px-3 py-2 font-mono text-xs text-docid-text" data-testid="integrations-key-value">{newKey.key}</code>
              <button type="button" onClick={() => copy(newKey.key)} className="docid-button-secondary">{copied ? <><CheckCircle2 className="h-4 w-4 text-docid-secondary" /> Copiada</> : <><Copy className="h-4 w-4" /> Copiar</>}</button>
              <button type="button" onClick={() => setNewKey(null)} className="docid-button-secondary">Já copiei</button>
            </div>
          </div>
        )}

        {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}

        {keys === null ? <p className="text-sm text-docid-muted">A carregar…</p> : active.length === 0 && revoked.length === 0 ? (
          <p className="text-sm text-docid-muted">Ainda não há chaves. Crie uma para ligar o primeiro programa.</p>
        ) : (
          <ul className="divide-y divide-docid-border rounded-lg border border-docid-border" data-testid="integrations-keys">
            {[...active, ...revoked].map(k => (
              <li key={k.id} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${k.revokedAt ? "opacity-60" : ""}`}>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-docid-text">
                    {k.name}
                    <code className="font-mono text-xs text-docid-muted">{k.keyPrefix}…</code>
                    {k.revokedAt ? <StatusChip tone="neutral">Revogada</StatusChip> : <StatusChip tone="success">Ativa</StatusChip>}
                  </p>
                  <p className="mt-0.5 text-xs text-docid-muted">
                    {k.scopes.map(scopeLabel).join(" · ")} · criada por {k.createdByName ?? "—"} em {when(k.createdAt)} · último uso: {when(k.lastUsedAt)}
                  </p>
                </div>
                {!k.revokedAt && <button type="button" onClick={() => revoke(k)} className="docid-button-secondary text-docid-error" aria-label={`Revogar a chave ${k.name}`}>Revogar</button>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="docid-panel space-y-3 p-6">
        <h3 className="text-sm font-semibold text-docid-text">Para o técnico que vai fazer a ligação</h3>
        <p className="text-xs text-docid-muted">
          Envie cada documento num pedido <code className="font-mono">multipart/form-data</code> com o ficheiro e a categoria.
          Com <code className="font-mono">externalSystem</code> e <code className="font-mono">externalRef</code> (o número no sistema de origem), o mesmo documento enviado duas vezes fica arquivado uma só vez.
          A resposta traz o identificador e o link do QR de autenticidade. Limite: 120 pedidos por minuto por chave.
        </p>
        <pre className="overflow-x-auto rounded-md bg-docid-surface-highest p-3 font-mono text-[11px] leading-relaxed text-docid-text" data-testid="integrations-example">{`curl -X POST ${apiBaseUrl}/integrations/v1/documents \\
  -H "Authorization: Bearer did_…" \\
  -F "file=@FT_A2026_63.pdf" \\
  -F "categoryId=FAT" \\
  -F "externalSystem=SuaFatura" \\
  -F "externalRef=FT A2026/63" \\
  -F "counterparty=Cliente Exemplo, Lda" \\
  -F "counterpartyNif=5000000000" \\
  -F "amount=27800.00"`}</pre>
        <p className="text-xs text-docid-muted">
          Outros pedidos: <code className="font-mono">GET /integrations/v1/categories</code> (as categorias e os seus códigos),{" "}
          <code className="font-mono">GET /integrations/v1/documents?externalSystem=…&amp;externalRef=…</code> e{" "}
          <code className="font-mono">GET /integrations/v1/documents/&lt;identificador&gt;</code>.
        </p>
      </div>
    </div>
  );
}
