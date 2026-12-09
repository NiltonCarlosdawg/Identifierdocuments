import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, Power, PowerOff, Workflow } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { useAuthStore } from "../stores/authStore";
import { StatusChip, askConfirm } from "./docid-ui";

interface Step { name: string; approverRole?: "ORG_ADMIN" | "SECTOR_SUPERVISOR"; approverUserId?: string; dueDays?: number }
interface Template { id: string; name: string; categoryId: string | null; active: boolean; steps: Array<{ id: string; position: number; name: string; approverRole: string | null; approverUserId: string | null; dueDays: number | null }> }

const ROLES: Array<{ value: "ORG_ADMIN" | "SECTOR_SUPERVISOR"; label: string }> = [
  { value: "ORG_ADMIN", label: "Administrador" },
  { value: "SECTOR_SUPERVISOR", label: "Supervisor de setor" },
];

export default function WorkflowsSettings() {
  const isAdmin = useAuthStore(s => s.user?.roles?.includes("ORG_ADMIN")) ?? false;
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([]);
  const [users, setUsers] = useState<Array<{ id: string; fullName: string }>>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState<{ name: string; categoryId: string; steps: Step[] }>({ name: "", categoryId: "", steps: [{ name: "", approverRole: "ORG_ADMIN" }] });

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ data: Template[] }>("/workflows/templates");
      setTemplates(r.data || []);
    } catch (err) {
      setError(mapError(err, "Não foi possível carregar os fluxos."));
      setTemplates([]);
    }
    try {
      const c = await api.get<{ data: { groups: Record<string, Array<{ id: string; name: string }>> } }>("/categories");
      setCategories(Object.values(c.data.groups || {}).flat().sort((a, b) => a.name.localeCompare(b.name, "pt")));
    } catch {}
    try {
      const u = await api.get<{ data: Array<{ id: string; fullName: string }> }>("/users?limit=100");
      setUsers((u.data || []).map(x => ({ id: x.id, fullName: x.fullName })));
    } catch {}
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, fn: () => Promise<void>, failMsg: string) => {
    setBusy(key); setError(""); setNotice("");
    try { await fn(); await load(); } catch (err) { setError(mapError(err, failMsg)); } finally { setBusy(""); }
  };

  const create = () => run("create", async () => {
    const steps = form.steps.map(s => ({
      name: s.name.trim(),
      approverRole: s.approverUserId ? undefined : s.approverRole,
      approverUserId: s.approverUserId || undefined,
      dueDays: s.dueDays || undefined,
    }));
    await api.post("/workflows/templates", {
      name: form.name.trim(),
      categoryId: form.categoryId || null,
      steps,
    });
    setForm({ name: "", categoryId: "", steps: [{ name: "", approverRole: "ORG_ADMIN" }] });
    setNotice("Fluxo criado.");
  }, "Não foi possível criar o fluxo.");

  const toggle = (t: Template) => run(`toggle-${t.id}`, async () => {
    await api.patch(`/workflows/templates/${t.id}`, { active: !t.active });
    setNotice(t.active ? "Fluxo desactivado." : "Fluxo activado.");
  }, "Não foi possível alterar o fluxo.");

  const remove = async (t: Template) => {
    if (!(await askConfirm({ title: "Apagar este fluxo?", message: "Os fluxos já iniciados mantêm-se. Os modelos apagados não podem ser reutilizados.", confirmLabel: "Apagar", danger: true }))) return;
    await run(`del-${t.id}`, async () => { await api.delete(`/workflows/templates/${t.id}`); setNotice("Fluxo apagado."); },
      "Não foi possível apagar o fluxo.");
  };

  const addStep = () => setForm(f => ({ ...f, steps: [...f.steps, { name: "", approverRole: "ORG_ADMIN" }] }));
  const removeStep = (i: number) => setForm(f => ({ ...f, steps: f.steps.filter((_, idx) => idx !== i) }));
  const updateStep = (i: number, patch: Partial<Step>) => setForm(f => ({ ...f, steps: f.steps.map((s, idx) => idx === i ? { ...s, ...patch } : s) }));

  if (!isAdmin) return <p className="text-sm text-docid-muted">Só um administrador configura os fluxos.</p>;

  return (
    <div className="docid-panel space-y-4 p-5" data-testid="workflows-settings">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><Workflow className="h-4 w-4" /> Fluxos de aprovação</h3>
        <p className="mt-1 text-xs text-docid-muted">
          Modelos com 1 a 10 etapas por ordem. Cada etapa decide-se por papel ou por uma pessoa. O prazo (dias) avisa quem tem de decidir quando passa.
        </p>
      </div>
      {error && <p className="rounded-lg border border-docid-error/30 bg-docid-error/10 p-2 text-xs text-docid-error" role="alert">{error}</p>}
      {notice && <p className="text-xs text-docid-secondary" role="status">{notice}</p>}

      {templates === null ? <p className="text-sm text-docid-muted">A carregar…</p>
        : templates.length === 0 ? <p className="text-sm text-docid-muted">Ainda não há fluxos.</p>
        : (
          <ul className="divide-y divide-docid-border rounded-lg border border-docid-border">
            {templates.map(t => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-docid-text">
                    {t.name}
                    <span className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-medium ${t.active ? "bg-docid-secondary/15 text-docid-secondary" : "bg-docid-muted/15 text-docid-muted"}`}>{t.active ? "Activo" : "Inactivo"}</span>
                  </p>
                  <p className="text-[11px] text-docid-muted">
                    {t.steps.length} etapa{t.steps.length === 1 ? "" : "s"}: {t.steps.map(s => s.name).join(" → ")}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => void toggle(t)} disabled={busy === `toggle-${t.id}`} className="docid-button-secondary text-xs">
                    {t.active ? <PowerOff className="h-3.5 w-3.5" /> : <Power className="h-3.5 w-3.5" />} {t.active ? "Desactivar" : "Activar"}
                  </button>
                  <button onClick={() => void remove(t)} disabled={busy === `del-${t.id}`} className="docid-button-secondary text-xs text-docid-error" aria-label={`Apagar ${t.name}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

      <div className="space-y-2 border-t border-docid-border pt-3">
        <p className="text-xs font-medium text-docid-muted">Novo fluxo</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-docid-muted">Nome
            <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} className="docid-input mt-1 w-56 text-sm" placeholder="Aprovação de factura" />
          </label>
          <label className="text-xs text-docid-muted">Categoria
            <select value={form.categoryId} onChange={e => setForm(f => ({ ...f, categoryId: e.target.value }))} className="docid-input mt-1 w-44 text-sm">
              <option value="">Qualquer</option>
              {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <div className="space-y-2">
          {form.steps.map((s, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2 rounded-lg border border-docid-border p-2">
              <label className="text-xs text-docid-muted">Etapa
                <input value={s.name} onChange={e => updateStep(i, { name: e.target.value })} className="docid-input mt-1 w-40 text-sm" placeholder="Revisão" />
              </label>
              <label className="text-xs text-docid-muted">Decide por
                <select value={s.approverUserId ? "user" : (s.approverRole || "ORG_ADMIN")} onChange={e => {
                  const v = e.target.value;
                  if (v === "user") updateStep(i, { approverRole: undefined });
                  else updateStep(i, { approverUserId: undefined, approverRole: v as "ORG_ADMIN" | "SECTOR_SUPERVISOR" });
                }} className="docid-input mt-1 w-44 text-sm">
                  {ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                  <option value="user">Uma pessoa</option>
                </select>
              </label>
              {s.approverUserId === undefined && !s.approverRole ? null : null}
              {form.steps[i].approverUserId !== undefined || (form.steps[i].approverRole === undefined && form.steps[i].approverUserId === undefined) ? (
                <label className="text-xs text-docid-muted">Pessoa
                  <select value={s.approverUserId || ""} onChange={e => updateStep(i, { approverUserId: e.target.value || undefined })} className="docid-input mt-1 w-44 text-sm">
                    <option value="">Escolher…</option>
                    {users.map(u => <option key={u.id} value={u.id}>{u.fullName}</option>)}
                  </select>
                </label>
              ) : null}
              <label className="text-xs text-docid-muted">Prazo (dias)
                <input type="number" min={1} max={365} value={s.dueDays || ""} onChange={e => updateStep(i, { dueDays: e.target.value ? Number(e.target.value) : undefined })} className="docid-input mt-1 w-20 text-sm" />
              </label>
              {form.steps.length > 1 && (
                <button onClick={() => removeStep(i)} className="docid-button-secondary text-xs text-docid-error" aria-label="Remover etapa"><Trash2 className="h-3.5 w-3.5" /></button>
              )}
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <button onClick={addStep} className="docid-button-secondary text-xs"><Plus className="h-3.5 w-3.5" /> Etapa</button>
          <button onClick={() => void create()} disabled={busy === "create" || !form.name.trim() || form.steps.some(s => !s.name.trim())} className="docid-button-primary text-xs">
            <Plus className="h-3.5 w-3.5" /> Criar fluxo
          </button>
        </div>
      </div>
    </div>
  );
}
