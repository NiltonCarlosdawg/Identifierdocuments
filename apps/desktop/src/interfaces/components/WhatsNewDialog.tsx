import { Sparkles, Wrench } from "lucide-react";
import { Modal } from "./docid-ui";
import type { ReleaseNotes } from "../../content/changelog";

const fmtDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("pt-AO", { day: "numeric", month: "long", year: "numeric" });

/** Janela "Novidades": o que mudou nas versões que a pessoa ainda não viu. */
export default function WhatsNewDialog({ notes, onClose }: { notes: ReleaseNotes[]; onClose: () => void }) {
  const title = notes.length === 1 ? `Novidades da versão ${notes[0].version}` : "Novidades desde a última vez";
  return (
    <Modal title={title} onClose={onClose} maxWidth="max-w-xl"
      footer={<button onClick={onClose} className="docid-button-primary" data-testid="whats-new-close" autoFocus>Entendi</button>}>
      <div className="space-y-6" data-testid="whats-new">
        {notes.map((n) => (
          <section key={n.version}>
            {notes.length > 1 && (
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-docid-muted">
                Versão {n.version} · {fmtDate(n.date)}
              </p>
            )}
            <p className="mb-3 text-sm font-semibold text-docid-text">{n.summary}</p>
            {n.features.length > 0 && (
              <div className="mb-3">
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-docid-primary-soft"><Sparkles className="h-3.5 w-3.5" /> Novidades</p>
                <ul className="list-disc space-y-1.5 pl-5 text-sm text-docid-text">{n.features.map((f) => <li key={f}>{f}</li>)}</ul>
              </div>
            )}
            {n.fixes.length > 0 && (
              <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-docid-secondary"><Wrench className="h-3.5 w-3.5" /> Correcções</p>
                <ul className="list-disc space-y-1.5 pl-5 text-sm text-docid-text">{n.fixes.map((f) => <li key={f}>{f}</li>)}</ul>
              </div>
            )}
          </section>
        ))}
      </div>
    </Modal>
  );
}
