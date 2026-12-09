import { useCallback, useEffect, useState } from "react";
import { Archive, Lock, Plus, Trash2, Unlock, CheckCircle2 } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { useAuthStore } from "../stores/authStore";

/**
 * Configurações → Organização (administradores): retenção de documentos e legal hold (0054).
 * Define prazos por categoria, bloqueia documentos em litígio e decide, nas revisões, manter ou
 * eliminar.
 */
interface Policy { id: string; name: string; categoryId: string | null; categoryName: string | null; retentionMonths: number; active: boolean }
interface Hold { id: string; documentId: string | null; identifierId: string | null; identifier: string | null; reason: string; caseReference: string | null; placedAt: string; releasedAt: string | null }
interface Review {
  id: string; documentId: string | null; documentRef: string | null; identifier: string | null;
  policyName: string | null; retentionMonths: number | null; dueAt: string; filename: string | null;
}
interface Category { id: string; name: string }

const MONTH_OPTIONS = [12, 24, 36, 60, 120, 240, 600];

export default function RetentionSettings() {
  const isAdmin = useAuthStore(s => s.user?.roles?.includes("ORG_ADMIN")) ?? false;
  const [policies, setPolicies] = useState<Policy[] | null>(null);
  const [holds, setHolds] = useState<Hold[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState({ name: "", categoryId: "", months: 60 });
  const [holdForm, setHoldForm] = useState({ identifier: "", reason: "", caseReference: "" });

  const load = useCallback(async () => {
    setError("");
    try {
      const [p, h, r] = await Promise.all([
        api.get<{ data: Policy[] }>("/retention/policies"),
        api.get<{ data: Hold[] }>("/retention/holds"),
        api.get<{ data: Review[] }>("/retention/reviews"),
      ]);
      setPolicies(p.data || []);
      setHolds(h.data || []);
      setReviews(r.data || []);
    } catch (err) {
      setError(mapError(err, "Não foi possível carregar a retenção."));
      setPolicies([]);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    api.get<{ data: { groups: Record<string, Category[]> } }>("/categories")
      .then(r => setCategories(Object.values(r.data.groups).flat().sort((a, b) => a.name.localeCompare(b.name, "pt"))))
      .catch(() => {});
  }, []);

  const run = async (name: string, fn: () => Promise<void>, failMsg: string) => {
    setBusy(name); setError(""); setMsg("");
    try { await fn(); await load(); } catch (err) { setError(mapError(err, failMsg)); } finally { setBusy(""); }
  };

  const createPolicy = () => run("policy", async () => {
    await api.post("/retention/policies", {
      name: form.name.trim(), categoryId: form.categoryId || null, retentionMonths: form.months,
    });
    setForm({ name: "", categoryId: "", months: 60 });
    setMsg("Política criada. O job diário passa a criar revisões quando o prazo terminar.");
  }, "Não foi possível criar a política.");

  const togglePolicy = (p: Policy) => run(`policy-${p.id}`, async () => {
    await api.patch(`/retention/policies/${p.id}`, { active: !p.active });
  }, "Não foi possível alterar a política.");

  const placeHold = () => run("hold", async () => {
    // A API recebe o id do identificador; a pessoa escreve o código do documento.
    const code = holdForm.identifier.trim();
    const doc = await api.get<{ data: { identifier?: { id: string } } }>(`/documents/${encodeURIComponent(code)}`);
    const identifierId = doc.data?.identifier?.id;
    if (!identifierId) throw new Error("Identificador sem registo.");
    await api.post("/retention/holds", {
      identifierId,
      reason: holdForm.reason.trim(),
      caseReference: holdForm.caseReference.trim() || undefined,
    });
    setHoldForm({ identifier: "", reason: "", caseReference: "" });
    setMsg("Documento bloqueado. Não será eliminado enquanto o bloqueio existir.");
  }, "Não foi possível bloquear. Confirme o identificador do documento.");

  const release = (h: Hold) => run(`hold-${h.id}`, async () => {
    await api.post(`/retention/holds/${h.id}/release`, {});
    setMsg("Bloqueio levantado.");
  }, "Não foi possível levantar o bloqueio.");

  const decide = (r: Review, decision: "keep" | "delete") => run(`review-${r.id}`, async () => {
    if (decision === "delete" && !window.confirm("Eliminar o documento? O ficheiro e as versões são apagados, e o identificador fica sem documento. Esta ação não se desfaz.")) return;
    await api.post(`/retention/reviews/${r.id}/decide`, { decision });
    setMsg(decision === "keep" ? "Documento mantido; a revisão volta no fim do novo prazo." : "Documento eliminado. Ficou registado na auditoria.");
  }, "Não foi possível decidir a revisão.");

  if (!isAdmin) {
    return <p className="text-sm text-docid-muted">Só um administrador da organização pode ver a retenção.</p>;
  }

  return (
    <div className="space-y-5" data-testid="retention-settings">
      {error && <p className="rounded-lg border border-docid-error/30 bg-docid-error/10 p-2 text-xs text-docid-error" role="alert">{error}</p>}
      {msg && <p className="text-xs text-docid-secondary" role="status">{msg}</p>}

      <section className="docid-panel space-y-3 p-5">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><Archive className="h-4 w-4" /> Retenção de documentos</h3>
          <p className="mt-1 text-xs text-docid-muted">Quanto tempo se guardam os documentos. Quando o prazo termina, o job diário cria uma revisão: alguém decide manter (com novo prazo) ou eliminar. A categoria manda sobre a regra geral.</p>
        </div>
        {policies === null ? <p className="text-sm text-docid-muted">A carregar…</p> : policies.length === 0 ? (
          <p className="text-sm text-docid-muted">Ainda não há políticas. Sem política, nada é revisto nem eliminado.</p>
        ) : (
          <ul className="divide-y divide-docid-border rounded-lg border border-docid-border">
            {policies.map(p => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm text-docid-text">{p.name}</p>
                  <p className="text-[11px] text-docid-muted">{p.categoryName || "Todos os documentos"} · guardar {p.retentionMonths} meses{p.active ? "" : " · inactiva"}</p>
                </div>
                <button onClick={() => void togglePolicy(p)} disabled={!!busy} className="docid-button-secondary text-xs">{p.active ? "Desactivar" : "Activar"}</button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-docid-muted">Nome
            <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} maxLength={120} className="docid-input mt-1 w-52 text-sm" placeholder="Ex.: Banca — 10 anos" />
          </label>
          <label className="text-xs text-docid-muted">Categoria
            <select value={form.categoryId} onChange={e => setForm(f => ({ ...f, categoryId: e.target.value }))} className="docid-input mt-1 w-52 text-sm">
              <option value="">Todos os documentos</option>
              {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="text-xs text-docid-muted">Guardar
            <select value={form.months} onChange={e => setForm(f => ({ ...f, months: Number(e.target.value) }))} className="docid-input mt-1 w-32 text-sm">
              {MONTH_OPTIONS.map(m => <option key={m} value={m}>{m} meses</option>)}
            </select>
          </label>
          <button onClick={() => void createPolicy()} disabled={!!busy || !form.name.trim()} className="docid-button-primary text-xs"><Plus className="h-3.5 w-3.5" /> Criar política</button>
        </div>
      </section>

      <section className="docid-panel space-y-3 p-5">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><Lock className="h-4 w-4" /> Bloqueios (legal hold)</h3>
          <p className="mt-1 text-xs text-docid-muted">Um documento bloqueado nunca é eliminado. Use para litígios, auditorias ou pedidos de autoridade.</p>
        </div>
        {holds.length === 0 ? <p className="text-sm text-docid-muted">Sem bloqueios activos.</p> : (
          <ul className="divide-y divide-docid-border rounded-lg border border-docid-border">
            {holds.map(h => (
              <li key={h.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm text-docid-text">{h.identifier || h.documentId}</p>
                  <p className="text-[11px] text-docid-muted">{h.reason}{h.caseReference ? ` · processo ${h.caseReference}` : ""} · {new Date(h.placedAt).toLocaleDateString("pt-AO")}</p>
                </div>
                <button onClick={() => void release(h)} disabled={!!busy} className="docid-button-secondary text-xs"><Unlock className="h-3.5 w-3.5" /> Levantar</button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-docid-muted">Identificador do documento
            <input value={holdForm.identifier} onChange={e => setHoldForm(f => ({ ...f, identifier: e.target.value }))} className="docid-input mt-1 w-56 text-sm" placeholder="VL-CTR-2026-0101-001" />
          </label>
          <label className="flex-1 text-xs text-docid-muted">Motivo
            <input value={holdForm.reason} onChange={e => setHoldForm(f => ({ ...f, reason: e.target.value }))} maxLength={500} className="docid-input mt-1 w-full text-sm" placeholder="Processo judicial 12/2026" />
          </label>
          <label className="text-xs text-docid-muted">Processo
            <input value={holdForm.caseReference} onChange={e => setHoldForm(f => ({ ...f, caseReference: e.target.value }))} maxLength={200} className="docid-input mt-1 w-36 text-sm" />
          </label>
          <button onClick={() => void placeHold()} disabled={!!busy || !holdForm.identifier.trim() || !holdForm.reason.trim()} className="docid-button-primary text-xs"><Lock className="h-3.5 w-3.5" /> Bloquear</button>
        </div>
      </section>

      <section className="docid-panel space-y-3 p-5">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><Trash2 className="h-4 w-4" /> Revisões de eliminação</h3>
          <p className="mt-1 text-xs text-docid-muted">Documentos cujo prazo terminou. Manter adia a próxima revisão para o fim do prazo da política.</p>
        </div>
        {reviews.length === 0 ? <p className="flex items-center gap-2 text-sm text-docid-muted"><CheckCircle2 className="h-4 w-4" /> Nada à espera de decisão.</p> : (
          <ul className="divide-y divide-docid-border rounded-lg border border-docid-border">
            {reviews.map(r => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm text-docid-text">{r.identifier || r.documentRef || r.documentId}</p>
                  <p className="text-[11px] text-docid-muted">{r.filename || "documento"} · {r.policyName} ({r.retentionMonths} meses) · prazo em {new Date(r.dueAt).toLocaleDateString("pt-AO")}</p>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => void decide(r, "keep")} disabled={!!busy} className="docid-button-secondary text-xs">Manter</button>
                  <button onClick={() => void decide(r, "delete")} disabled={!!busy} className="docid-button-secondary text-xs text-docid-error">Eliminar</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
