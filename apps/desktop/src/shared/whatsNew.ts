/**
 * Janela "Novidades": que notas mostrar depois de uma actualização.
 * A última versão vista fica no próprio aparelho (localStorage do WebView, que sobrevive às
 * actualizações da app).
 */
import { CHANGELOG, type ReleaseNotes } from "../content/changelog";

export const LAST_SEEN_KEY = "docid.whatsNew.lastSeenVersion";

/** Compara versões "1.2.10" numericamente (1.2.10 > 1.2.9). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/**
 * Notas a mostrar, da mais recente para a mais antiga:
 *  - nunca viu nenhuma versão (primeira vez com esta janela) → só as da versão actual;
 *  - já viu a actual (ou uma mais recente) → nada;
 *  - senão → todas as versões depois da última vista, até à actual (quem salta versões vê tudo).
 */
export function notesToShow(lastSeen: string | null, current: string, changelog: ReleaseNotes[] = CHANGELOG): ReleaseNotes[] {
  if (lastSeen && compareVersions(lastSeen, current) >= 0) return [];
  const upToCurrent = changelog.filter((n) => compareVersions(n.version, current) <= 0);
  if (!lastSeen) return upToCurrent.filter((n) => n.version === current);
  return upToCurrent.filter((n) => compareVersions(n.version, lastSeen) > 0)
    .sort((x, y) => compareVersions(y.version, x.version));
}

export function readLastSeen(): string | null {
  try { return localStorage.getItem(LAST_SEEN_KEY); } catch { return null; }
}

export function markSeen(version: string) {
  try { localStorage.setItem(LAST_SEEN_KEY, version); } catch { /* sem armazenamento: volta a aparecer, sem mal */ }
}
