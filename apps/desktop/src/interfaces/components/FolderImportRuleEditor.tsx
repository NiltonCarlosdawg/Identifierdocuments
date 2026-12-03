import { useEffect, useState } from "react";
import { Zap } from "lucide-react";
import { loadRules, saveRule, type FolderImportRule } from "../../shared/folderImport";
import { usePlanFeature } from "../stores/planStore";
import { PlanLockedNotice } from "./PlanGate";

interface Category { id: string; name: string }

/** Regra de importação automática de uma pasta vigiada (Primavera, outros ERP sem API). */
export default function FolderImportRuleEditor({ folder, categories }: { folder: string; categories: Category[] }) {
  const [rule, setRule] = useState<FolderImportRule | null>(() => loadRules()[folder] ?? null);
  const [open, setOpen] = useState(false);
  const inPlan = usePlanFeature("integrations");
  const [draft, setDraft] = useState<FolderImportRule>({ categoryId: rule?.categoryId ?? "FAT", system: rule?.system ?? "Primavera" });

  useEffect(() => {
    const onChange = () => setRule(loadRules()[folder] ?? null);
    window.addEventListener("docid:folder-import-rules", onChange);
    return () => window.removeEventListener("docid:folder-import-rules", onChange);
  }, [folder]);

  const catName = (id: string) => categories.find(c => c.id === id)?.name ?? id;

  if (!inPlan) {
    return rule
      ? <p className="text-xs text-docid-muted" data-testid="folder-import-paused">Importação automática em pausa: as integrações não estão incluídas no plano da organização.</p>
      : <PlanLockedNotice feature="integrations" compact />;
  }

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {rule ? (
          <span className="flex items-center gap-1.5 rounded-full bg-docid-secondary/15 px-2.5 py-1 font-medium text-docid-secondary" data-testid="folder-import-on">
            <Zap className="h-3 w-3" /> Importação automática: {catName(rule.categoryId)} · {rule.system}
          </span>
        ) : <span className="text-docid-muted">Os ficheiros detetados esperam pela sua decisão.</span>}
        <button type="button" onClick={() => { setDraft({ categoryId: rule?.categoryId ?? "FAT", system: rule?.system ?? "Primavera" }); setOpen(true); }}
          className="docid-button-secondary px-2.5 py-1 text-xs" data-testid="folder-import-edit">{rule ? "Alterar" : "Importar automaticamente"}</button>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-docid-border bg-docid-surface-low/60 p-3 text-xs">
      <p className="text-docid-muted">
        Para programas que gravam os documentos em PDF nesta pasta (por exemplo o Primavera). Cada PDF ou imagem novo é arquivado sozinho,
        com um identificador. O nome do ficheiro identifica o documento: o mesmo ficheiro gravado outra vez não fica duplicado.
        Os ficheiros que já estão na pasta e ainda não foram adicionados também são importados.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="font-semibold text-docid-muted">Categoria
          <select value={draft.categoryId} onChange={e => setDraft(d => ({ ...d, categoryId: e.target.value }))} className="docid-input mt-1 block min-w-[14rem] py-1.5 text-xs" data-testid="folder-import-category">
            {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="font-semibold text-docid-muted">Programa de origem
          <input value={draft.system} onChange={e => setDraft(d => ({ ...d, system: e.target.value }))} maxLength={40} className="docid-input mt-1 block w-44 py-1.5 text-xs" data-testid="folder-import-system" />
        </label>
        <div className="flex gap-2">
          <button type="button" disabled={!draft.categoryId || !draft.system.trim()} onClick={() => { saveRule(folder, { categoryId: draft.categoryId, system: draft.system.trim() }); setOpen(false); }}
            className="docid-button-primary px-3 py-1.5 text-xs" data-testid="folder-import-save">Ativar</button>
          {rule && <button type="button" onClick={() => { saveRule(folder, null); setOpen(false); }} className="docid-button-secondary px-3 py-1.5 text-xs text-docid-error">Desativar</button>}
          <button type="button" onClick={() => setOpen(false)} className="docid-button-secondary px-3 py-1.5 text-xs">Cancelar</button>
        </div>
      </div>
    </div>
  );
}
