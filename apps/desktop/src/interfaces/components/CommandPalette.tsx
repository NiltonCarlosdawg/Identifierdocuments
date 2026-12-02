import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, FileText, Fingerprint, Loader2, Search, User } from "lucide-react";
import { api } from "../../infrastructure/di/container";
import { useDebouncedValue } from "../hooks/useDebouncedValue";

type Icon = ComponentType<{ className?: string }>;
export interface PaletteLink { to: string; label: string; icon: Icon; hint?: string }

interface SearchData {
  identifiers: { id: string; identifier: string; categoryName: string | null; issuedTo: string | null }[];
  identifiersTotal: number;
  documents: { id: string; filename: string | null; identifier: string | null; matchedInText: boolean }[];
  documentsTotal: number;
  people: { id: string; fullName: string; email: string }[];
}
interface Entry { key: string; group: string; label: string; detail?: string; icon: Icon; to: string; mono?: boolean }

/** Sem acentos e em minúsculas, para comparar com o que se escreve. */
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Pesquisa global (Ctrl+K): ações, páginas e, a partir de 2 letras, identificadores, documentos e
 * pessoas (GET /search, com as regras de acesso das listas). Setas para escolher, Enter para abrir.
 */
export default function CommandPalette({ onClose, actions, pages }: { onClose: () => void; actions: PaletteLink[]; pages: PaletteLink[] }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [data, setData] = useState<SearchData | null>(null);
  const [loading, setLoading] = useState(false);
  const debounced = useDebouncedValue(q.trim(), 200);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (debounced.length < 2) { setData(null); setLoading(false); return; }
    let alive = true;
    setLoading(true);
    api.get<{ data: SearchData }>(`/search?q=${encodeURIComponent(debounced)}`)
      .then(r => { if (alive) setData(r.data); })
      .catch(() => { if (alive) setData(null); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [debounced]);

  const entries = useMemo<Entry[]>(() => {
    const t = q.trim();
    const match = (l: PaletteLink) => !t || norm(l.label).includes(norm(t));
    const out: Entry[] = [];
    if (t) out.push({ key: "docs-search", group: "Pesquisar", label: `Procurar «${t}» em documentos`, detail: "Nome, identificador, cliente, NIF e texto do documento", icon: Search, to: `/documentos?q=${encodeURIComponent(t)}` });
    if (data) {
      for (const i of data.identifiers) out.push({ key: `i-${i.id}`, group: "Identificadores", label: i.identifier, mono: true, detail: [i.categoryName, i.issuedTo].filter(Boolean).join(" · "), icon: Fingerprint, to: `/identificadores?q=${encodeURIComponent(i.identifier)}` });
      for (const d of data.documents) out.push({ key: `d-${d.id}`, group: "Documentos", label: d.filename ?? d.identifier ?? "Documento", detail: [d.identifier, d.matchedInText ? "encontrado no texto" : null].filter(Boolean).join(" · "), icon: FileText, to: `/documentos?q=${encodeURIComponent(d.identifier ?? d.filename ?? t)}&doc=${d.id}` });
      for (const p of data.people) out.push({ key: `p-${p.id}`, group: "Pessoas", label: p.fullName, detail: p.email, icon: User, to: `/utilizadores/${p.id}` });
    }
    for (const a of actions.filter(match)) out.push({ key: `a-${a.to}`, group: "Ações", label: a.label, detail: a.hint, icon: a.icon, to: a.to });
    for (const p of pages.filter(match)) out.push({ key: `g-${p.to}`, group: "Ir para", label: p.label, icon: p.icon, to: p.to });
    return out;
  }, [q, data, actions, pages]);

  useEffect(() => { setActive(0); }, [q, data]);
  useEffect(() => { listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const go = (e?: Entry) => { if (!e) return; onClose(); navigate(e.to); };
  const onKey = (ev: React.KeyboardEvent) => {
    if (ev.key === "ArrowDown") { ev.preventDefault(); setActive(i => Math.min(entries.length - 1, i + 1)); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); setActive(i => Math.max(0, i - 1)); }
    else if (ev.key === "Enter") { ev.preventDefault(); go(entries[active]); }
    else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); onClose(); }
  };

  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/50 p-3 pt-[10vh] backdrop-blur-sm sm:p-6 sm:pt-[12vh]" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Pesquisa global" className="docid-panel w-full max-w-xl overflow-hidden shadow-2xl" data-testid="command-palette">
        <div className="flex items-center gap-3 border-b border-docid-border px-4">
          {loading ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-docid-muted" /> : <Search className="h-4 w-4 shrink-0 text-docid-muted" />}
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} onKeyDown={onKey} data-testid="global-search"
            role="combobox" aria-expanded="true" aria-controls="palette-results" aria-activedescendant={entries[active] ? `palette-${entries[active].key}` : undefined}
            placeholder="Pesquisar identificadores, documentos, pessoas ou ir para…" enterKeyHint="search"
            className="w-full border-none bg-transparent py-3.5 text-base text-docid-text outline-none placeholder:text-docid-muted sm:text-sm" />
          <kbd className="hidden shrink-0 rounded border border-docid-border px-1.5 py-0.5 text-xs text-docid-muted sm:block">Esc</kbd>
        </div>
        <ul id="palette-results" ref={listRef} role="listbox" className="max-h-[60vh] overflow-y-auto p-1.5">
          {entries.length === 0 && <li className="px-3 py-6 text-center text-sm text-docid-muted">{loading ? "A procurar…" : "Sem resultados."}</li>}
          {entries.map((e, i) => {
            const header = e.group !== lastGroup ? e.group : null;
            lastGroup = e.group;
            return (
              <li key={e.key}>
                {header && <p className="px-3 pb-1 pt-2.5 text-xs font-medium text-docid-muted">{header}</p>}
                <button type="button" id={`palette-${e.key}`} role="option" aria-selected={i === active} data-index={i}
                  onMouseMove={() => setActive(i)} onClick={() => go(e)}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${i === active ? "bg-docid-primary/15 text-docid-text" : "text-docid-text"}`}>
                  <e.icon className="h-4 w-4 shrink-0 text-docid-muted" />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-sm ${e.mono ? "font-mono" : ""}`}>{e.label}</span>
                    {e.detail && <span className="block truncate text-xs text-docid-muted">{e.detail}</span>}
                  </span>
                  {i === active && <ArrowRight className="h-4 w-4 shrink-0 text-docid-muted" />}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="hidden items-center gap-4 border-t border-docid-border px-4 py-2 text-xs text-docid-muted sm:flex">
          <span><kbd className="font-sans">↑↓</kbd> escolher</span><span><kbd className="font-sans">Enter</kbd> abrir</span><span><kbd className="font-sans">Ctrl K</kbd> abrir a pesquisa em qualquer ecrã</span>
        </div>
      </div>
    </div>
  );
}
