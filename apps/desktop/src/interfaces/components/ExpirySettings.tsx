import { useEffect, useMemo, useState } from "react";
import { CalendarClock, Plus, Trash2, CheckCircle2 } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";

const DAY_OPTIONS = [30, 60, 90, 120, 180];
interface Rule { categoryId: string; firstNoticeDays: number }
interface Category { id: string; name: string; group: string }

/**
 * Configurações → Organização (administradores): quando sai o primeiro aviso de validade. Por
 * omissão 30 dias antes; por categoria pode ser outro (ex. 90 para contratos e licenças).
 * Os avisos a 7 dias e no dia em que expira mantêm-se, e às segundas sai um resumo semanal.
 */
export default function ExpirySettings() {
  const [days, setDays] = useState(30);
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api.get<{ data: { firstNoticeDays: number; rules: Rule[] } }>("/tenants/me/expiry-settings")
      .then(r => { setDays(r.data.firstNoticeDays); setRules(r.data.rules.map(x => ({ categoryId: x.categoryId, firstNoticeDays: x.firstNoticeDays }))); })
      .catch(() => setRules([]));
    api.get<{ data: { groups: Record<string, Category[]> } }>("/categories")
      .then(r => setCategories(Object.values(r.data.groups).flat().sort((a, b) => a.name.localeCompare(b.name, "pt"))))
      .catch(() => {});
  }, []);

  const used = useMemo(() => new Set((rules ?? []).map(r => r.categoryId)), [rules]);
  const free = categories.filter(c => !used.has(c.id));
  const setRule = (i: number, patch: Partial<Rule>) => setRules(rs => (rs ?? []).map((r, k) => k === i ? { ...r, ...patch } : r));

  const save = async () => {
    if (!rules) return;
    setSaving(true); setMsg(""); setError("");
    try {
      await api.put("/tenants/me/expiry-settings", { firstNoticeDays: days, rules: rules.filter(r => r.categoryId) });
      setMsg("Guardado. Vale a partir da próxima verificação diária.");
    } catch (err) {
      setError(mapError(err, "Não foi possível guardar os avisos de validade."));
    } finally { setSaving(false); }
  };

  const daySelect = (value: number, onChange: (v: number) => void, label: string) => (
    <select value={value} onChange={e => onChange(Number(e.target.value))} className="docid-input w-36" aria-label={label}>
      {[...new Set([...DAY_OPTIONS, value])].sort((a, b) => a - b).map(d => <option key={d} value={d}>{d} dias antes</option>)}
    </select>
  );

  return (
    <div className="docid-panel space-y-4 p-6" data-testid="expiry-settings">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><CalendarClock className="h-4 w-4" /> Avisos de validade</h3>
        <p className="mt-1 text-xs text-docid-muted">Quando sai o primeiro aviso de um documento a expirar. Depois há um aviso a 7 dias e outro no dia em que expira, e às segundas-feiras cada pessoa recebe um resumo da semana.</p>
      </div>
      {/* Só depois de ler o que está guardado: senão a leitura, ao chegar, apagava o que se escolheu entretanto. */}
      {rules === null ? <p className="text-sm text-docid-muted">A carregar…</p> : (
      <label className="flex flex-wrap items-center gap-3 text-sm text-docid-text">
        Primeiro aviso, por omissão: {daySelect(days, setDays, "Primeiro aviso por omissão")}
      </label>
      )}
      <div className="space-y-2">
        <p className="text-xs font-medium text-docid-muted">Exceções por categoria (ex.: contratos e licenças com mais antecedência)</p>
        {(rules ?? []).map((r, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <select value={r.categoryId} onChange={e => setRule(i, { categoryId: e.target.value })} className="docid-input min-w-[14rem] flex-1" aria-label="Categoria">
              {[...categories.filter(c => c.id === r.categoryId), ...free].map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {daySelect(r.firstNoticeDays, v => setRule(i, { firstNoticeDays: v }), `Primeiro aviso para ${r.categoryId}`)}
            <button type="button" onClick={() => setRules(rs => (rs ?? []).filter((_, k) => k !== i))} aria-label="Remover exceção" className="rounded-lg p-2 text-docid-muted hover:bg-docid-surface-high hover:text-docid-error"><Trash2 className="h-4 w-4" /></button>
          </div>
        ))}
        {rules !== null && free.length > 0 && (
          <button type="button" onClick={() => setRules(rs => [...(rs ?? []), { categoryId: free[0].id, firstNoticeDays: 90 }])} className="docid-button-secondary px-3 py-1.5 text-xs" data-testid="expiry-add-rule"><Plus className="h-3.5 w-3.5" /> Adicionar exceção</button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={save} disabled={saving || rules === null} className="docid-button-primary" data-testid="expiry-save">{saving ? "A guardar…" : "Guardar avisos"}</button>
        {msg && <p className="flex items-center gap-1.5 text-xs text-docid-secondary" role="status"><CheckCircle2 className="h-3.5 w-3.5" />{msg}</p>}
        {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}
      </div>
    </div>
  );
}
