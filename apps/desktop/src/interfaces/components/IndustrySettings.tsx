import { useEffect, useState } from "react";
import { Briefcase, CheckCircle2 } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { mapError } from "../../shared/errors/mapError";
import { plural } from "../../shared/helpers/plural";

export interface IndustryOption { id: string; name: string; sectors: { name: string; code: string }[] }

/**
 * Configurações → Organização (administradores): modelos por setor de atividade. Cada setor
 * acrescenta categorias próprias (ex.: Auto de Medição na Construção) e sugere departamentos.
 */
export default function IndustrySettings() {
  const [options, setOptions] = useState<IndustryOption[]>([]);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [createSectors, setCreateSectors] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");

  useEffect(() => {
    api.get<{ data: IndustryOption[] }>("/tenants/industries").then(r => setOptions(r.data)).catch(() => setOptions([]));
    api.get<{ data: { industries?: string[] } }>("/tenants/me")
      .then(r => { const v = r.data.industries ?? []; setSelected(v); setSaved(v); })
      .catch(() => setSelected([]));
  }, []);

  const toggle = (id: string) => setSelected(s => (s ?? []).includes(id) ? (s ?? []).filter(x => x !== id) : [...(s ?? []), id]);
  const changed = selected !== null && (selected.length !== saved.length || selected.some(s => !saved.includes(s)));

  const save = async () => {
    if (!selected) return;
    setSaving(true); setError(""); setResult("");
    try {
      const r = await api.put<{ data: { industries: string[]; sectorsCreated: { name: string }[] } }>("/tenants/me/industries", { industries: selected, createSectors });
      setSaved(r.data.industries); setSelected(r.data.industries);
      const created = r.data.sectorsCreated;
      setResult(created.length
        ? `Guardado. ${plural(created.length, "departamento criado", "departamentos criados")}: ${created.map(s => s.name).join(", ")}.`
        : "Guardado. As categorias do setor já aparecem ao gerar identificadores.");
    } catch (err) {
      setError(mapError(err, "Não foi possível guardar os setores de atividade."));
    } finally { setSaving(false); }
  };

  if (options.length === 0) return null;
  return (
    <div className="docid-panel space-y-4 p-6" data-testid="industry-settings">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-docid-text"><Briefcase className="h-4 w-4" /> Setor de atividade</h3>
        <p className="mt-1 text-xs text-docid-muted">Cada setor acrescenta categorias de documentos próprias e sugere departamentos. As categorias gerais continuam sempre disponíveis.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map(o => {
          const on = (selected ?? []).includes(o.id);
          return (
            <label key={o.id} className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition ${on ? "border-docid-primary bg-docid-primary/10" : "border-docid-border hover:bg-docid-surface-high"}`}>
              <input type="checkbox" checked={on} disabled={selected === null} onChange={() => toggle(o.id)} className="mt-0.5" data-testid={`industry-${o.id}`} />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-docid-text">{o.name}</span>
                <span className="block text-xs text-docid-muted">Departamentos sugeridos: {o.sectors.map(s => s.name).join(", ")}</span>
              </span>
            </label>
          );
        })}
      </div>
      <label className="flex items-center gap-2 text-sm text-docid-text">
        <input type="checkbox" checked={createSectors} onChange={e => setCreateSectors(e.target.checked)} />
        Criar os departamentos sugeridos que ainda não existem
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={save} disabled={!changed && !createSectors || saving || selected === null} className="docid-button-primary" data-testid="industry-save">{saving ? "A guardar..." : "Guardar setores"}</button>
        {result && <p className="flex items-center gap-1.5 text-xs text-docid-secondary" role="status"><CheckCircle2 className="h-3.5 w-3.5" />{result}</p>}
        {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}
      </div>
    </div>
  );
}
