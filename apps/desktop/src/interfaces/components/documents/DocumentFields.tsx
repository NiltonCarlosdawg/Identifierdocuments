import { useEffect, useState } from "react";
import { CalendarClock, Pencil, Sparkles } from "lucide-react";
import { api } from "../../../infrastructure/di/container";
import { mapError } from "../../../shared/errors/mapError";
import { formatAmount, formatDay, validityLabel, type DocFields } from "../../../shared/documentFields";

const TONE = {
  expired: "bg-docid-error/15 text-docid-error",
  soon: "bg-docid-tertiary/15 text-docid-tertiary",
  ok: "bg-docid-secondary/15 text-docid-secondary",
} as const;

export function ValidityBadge({ validUntil }: { validUntil?: string | null }) {
  if (!validUntil) return null;
  const v = validityLabel(validUntil);
  return <span className={`shrink-0 rounded-full px-1.5 text-[10px] ${TONE[v.tone]}`} data-testid="validity-badge" data-tone={v.tone}>{v.text}</span>;
}

interface Suggestion { value: string; quote: string; currency?: "AOA" | "USD" | "EUR" }
type Suggestions = Partial<Record<"counterparty" | "counterpartyNif" | "amount" | "validUntil", Suggestion>>;
interface SuggestResponse { suggestions: Suggestions; source: "ai" | "rules" | "none"; aiEnabled: boolean; hasText: boolean }

/** A frase do documento de onde veio a sugestão (para a pessoa confirmar). */
function Hint({ s }: { s?: Suggestion }) {
  if (!s) return null;
  return <span className="mt-1 block truncate text-[10px] font-normal text-docid-secondary" title={s.quote} data-testid="fields-hint">Sugerido de: «{s.quote}»</span>;
}

/**
 * Dados do documento no painel: outra parte, NIF, valor e validade. Guardar é PATCH
 * /identifiers/:identifier/fields (a API decide quem pode editar e valida o NIF e o valor).
 */
export default function DocumentFields({ identifier, initial, onSaved }: { identifier: string; initial: DocFields; onSaved: () => void }) {
  const [fields, setFields] = useState<DocFields>(initial);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ counterparty: "", counterpartyNif: "", amount: "", currency: "AOA", validUntil: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [hints, setHints] = useState<Suggestions>({});
  const [suggestNote, setSuggestNote] = useState("");
  useEffect(() => { setFields(initial); setEditing(false); setHints({}); setSuggestNote(""); }, [identifier]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = () => ({
    counterparty: fields.counterparty ?? "", counterpartyNif: fields.counterpartyNif ?? "",
    amount: fields.amount ? String(fields.amount).replace(".", ",") : "", currency: fields.currency ?? "AOA", validUntil: fields.validUntil ?? "",
  });
  const start = () => { setDraft(current()); setHints({}); setSuggestNote(""); setError(""); setEditing(true); };

  /** Pede sugestões e abre o formulário com elas nos campos vazios (nunca apaga o que já está preenchido). */
  const suggest = async () => {
    setSuggesting(true); setError(""); setSuggestNote("");
    try {
      const r = (await api.post<{ data: SuggestResponse }>(`/identifiers/${encodeURIComponent(identifier)}/fields/suggest`, {})).data;
      const base = editing ? draft : current();
      const s = r.suggestions;
      const next = { ...base };
      const used: Suggestions = {};
      if (s.counterparty && !base.counterparty) { next.counterparty = s.counterparty.value; used.counterparty = s.counterparty; }
      if (s.counterpartyNif && !base.counterpartyNif) { next.counterpartyNif = s.counterpartyNif.value; used.counterpartyNif = s.counterpartyNif; }
      if (s.amount && !base.amount) { next.amount = s.amount.value.replace(".", ","); next.currency = s.amount.currency ?? "AOA"; used.amount = s.amount; }
      if (s.validUntil && !base.validUntil) { next.validUntil = s.validUntil.value; used.validUntil = s.validUntil; }
      setDraft(next); setHints(used); setEditing(true);
      const found = Object.keys(used).length;
      setSuggestNote(
        !r.hasText ? "Este documento ainda não tem texto (um digitalizado à espera de OCR, ou um ficheiro sem texto)."
        : found === 0 ? "Não encontrei mais nada no texto do documento."
        : `${found} campo${found === 1 ? "" : "s"} sugerido${found === 1 ? "" : "s"}${r.source === "ai" ? " pelo assistente de IA" : " por regras automáticas"}. Confirme antes de guardar.`
        + (r.aiEnabled ? "" : " O administrador pode permitir o assistente de IA em Configurações → Organização."),
      );
    } catch (err) {
      setError(mapError(err, "Não foi possível sugerir os campos."));
    } finally { setSuggesting(false); }
  };
  const save = async () => {
    setSaving(true); setError("");
    try {
      const res = await api.patch<{ data: DocFields }>(`/identifiers/${encodeURIComponent(identifier)}/fields`, {
        counterparty: draft.counterparty || null, counterpartyNif: draft.counterpartyNif || null,
        amount: draft.amount || null, currency: draft.amount ? draft.currency : null, validUntil: draft.validUntil || null,
      });
      setFields(res.data); setEditing(false); setHints({}); setSuggestNote(""); onSaved();
    } catch (err) {
      setError(mapError(err, "Não foi possível guardar os dados do documento."));
    } finally { setSaving(false); }
  };

  const empty = !fields.counterparty && !fields.counterpartyNif && !fields.amount && !fields.validUntil;
  return (
    <div data-testid="document-fields">
      <div className="mb-2 flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-[11px] font-semibold text-docid-muted"><CalendarClock className="h-3.5 w-3.5" /> Dados do documento</p>
        <div className="flex items-center gap-3">
          <button type="button" onClick={suggest} disabled={suggesting} className="flex items-center gap-1 text-[11px] text-docid-primary-soft hover:underline disabled:opacity-60" data-testid="fields-suggest" title="Ler a outra parte, o NIF, o valor e a validade no texto do documento">
            <Sparkles className="h-3 w-3" /> {suggesting ? "A ler o documento…" : "Sugerir"}
          </button>
          {!editing && <button type="button" onClick={start} className="flex items-center gap-1 text-[11px] text-docid-primary-soft hover:underline" data-testid="fields-edit"><Pencil className="h-3 w-3" /> {empty ? "Preencher" : "Editar"}</button>}
        </div>
      </div>
      {!editing ? (
        empty ? <p className="text-xs text-docid-muted">Sem dados. Preencha a outra parte, o NIF, o valor e a validade para pesquisar e receber o aviso antes de o documento expirar.</p> : (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            {fields.counterparty && <div className="col-span-2"><dt className="text-[11px] text-docid-muted">Outra parte</dt><dd className="font-medium text-docid-text">{fields.counterparty}</dd></div>}
            {fields.counterpartyNif && <div><dt className="text-[11px] text-docid-muted">NIF</dt><dd className="font-mono text-docid-text">{fields.counterpartyNif}</dd></div>}
            {fields.amount && <div><dt className="text-[11px] text-docid-muted">Valor</dt><dd className="font-medium text-docid-text" data-testid="fields-amount">{formatAmount(fields.amount, fields.currency)}</dd></div>}
            {fields.validUntil && <div className="col-span-2"><dt className="text-[11px] text-docid-muted">Válido até</dt><dd className="flex items-center gap-2 font-medium text-docid-text">{formatDay(fields.validUntil)} <ValidityBadge validUntil={fields.validUntil} /></dd></div>}
          </dl>
        )
      ) : (
        <div className="space-y-3">
          {suggestNote && <p className="text-xs text-docid-muted" role="status" data-testid="fields-suggest-note">{suggestNote}</p>}
          <label className="block text-[11px] font-semibold text-docid-muted">Outra parte (cliente, fornecedor, colaborador)
            <input value={draft.counterparty} onChange={e => setDraft({ ...draft, counterparty: e.target.value })} maxLength={200} className="docid-input mt-1 w-full" data-testid="fields-counterparty" />
            <Hint s={hints.counterparty} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-[11px] font-semibold text-docid-muted">NIF
              <input value={draft.counterpartyNif} onChange={e => setDraft({ ...draft, counterpartyNif: e.target.value })} className="docid-input mt-1 w-full font-mono" placeholder="5417012345" data-testid="fields-nif" />
              <Hint s={hints.counterpartyNif} />
            </label>
            <label className="block text-[11px] font-semibold text-docid-muted">Válido até
              <input type="date" value={draft.validUntil} onChange={e => setDraft({ ...draft, validUntil: e.target.value })} className="docid-input mt-1 w-full" data-testid="fields-valid-until" />
              <Hint s={hints.validUntil} />
            </label>
          </div>
          <div className="grid grid-cols-[1fr_auto] gap-3">
            <label className="block text-[11px] font-semibold text-docid-muted">Valor
              <input value={draft.amount} onChange={e => setDraft({ ...draft, amount: e.target.value })} inputMode="decimal" className="docid-input mt-1 w-full" placeholder="125 000,00" data-testid="fields-amount-input" />
              <Hint s={hints.amount} />
            </label>
            <label className="block text-[11px] font-semibold text-docid-muted">Moeda
              <select value={draft.currency} onChange={e => setDraft({ ...draft, currency: e.target.value })} className="docid-input mt-1">
                <option value="AOA">Kz</option><option value="USD">USD</option><option value="EUR">EUR</option>
              </select>
            </label>
          </div>
          {error && <p className="text-xs text-docid-error" role="alert">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setEditing(false); setHints({}); setSuggestNote(""); }} className="docid-button-secondary text-xs">Cancelar</button>
            <button type="button" onClick={save} disabled={saving} className="docid-button-primary text-xs" data-testid="fields-save">{saving ? "A guardar…" : "Guardar"}</button>
          </div>
        </div>
      )}
    </div>
  );
}
