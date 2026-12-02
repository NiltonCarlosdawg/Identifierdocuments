/**
 * Sessão offline de 48 horas. A app pode trabalhar sem ligação ao servidor (fila de alterações,
 * números reservados), mas só durante 48 horas desde o último contacto com o servidor; depois
 * termina a sessão por segurança. A API aplica a mesma regra ao renovar o token
 * (OFFLINE_SESSION_SECONDS), por isso a regra vale mesmo que esta verificação seja contornada.
 *
 * Contacto com o servidor = a hora de emissão do token (dada pelo servidor, muda a cada renovação)
 * ou uma resposta bem-sucedida da API, a que for mais recente. Atrasar o relógio do computador
 * não estica o prazo: conta a hora mais avançada já vista.
 */
export const OFFLINE_LIMIT_MS = 48 * 3600 * 1000;
/** A partir daqui (sem ligação) mostra-se o aviso de que a sessão vai terminar. */
export const OFFLINE_WARN_MS = 36 * 3600 * 1000;

const KEY_CONTACT = "docid.session.lastContactAt";
const KEY_MAX_SEEN = "docid.session.maxSeenAt";
export const KEY_LOGOUT_REASON = "docid.session.logoutReason";

function read(key: string): number {
  try { const n = Number(localStorage.getItem(key)); return Number.isFinite(n) ? n : 0; } catch { return 0; }
}
function write(key: string, value: number) {
  try { localStorage.setItem(key, String(Math.round(value))); } catch { /* sem armazenamento: só conta o token */ }
}

/** Hora de emissão do token (ms), lida sem verificar a assinatura (só para esta contagem). */
export function tokenIssuedAtMs(token: string | null | undefined): number {
  if (!token) return 0;
  try {
    const p = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof p.iat === "number" ? p.iat * 1000 : 0;
  } catch { return 0; }
}

/** "Agora" que nunca anda para trás: protege contra atrasar o relógio do computador. */
export function effectiveNow(now = Date.now()): number {
  const t = Math.max(now, read(KEY_MAX_SEEN));
  write(KEY_MAX_SEEN, t);
  return t;
}

/** Uma resposta bem-sucedida do servidor. */
export function recordServerContact(now = Date.now()) {
  write(KEY_CONTACT, Math.max(read(KEY_CONTACT), now));
  effectiveNow(now);
}

export function lastServerContact(token: string | null | undefined): number {
  return Math.max(read(KEY_CONTACT), tokenIssuedAtMs(token));
}

/** Regra pura, testável: quanto falta (ms) até a sessão terminar; ≤ 0 = terminou. */
export function remainingMs(lastContact: number, now: number): number {
  if (!lastContact) return OFFLINE_LIMIT_MS; // sem informação: não termina às cegas (a API decide)
  return lastContact + OFFLINE_LIMIT_MS - now;
}

export function offlineSessionStatus(token: string | null | undefined, now = Date.now()) {
  const remaining = remainingMs(lastServerContact(token), effectiveNow(now));
  return { expired: remaining <= 0, remaining, warn: remaining > 0 && remaining <= OFFLINE_LIMIT_MS - OFFLINE_WARN_MS };
}

/** Ao sair (pela pessoa ou por esta regra): o próximo login começa do zero. */
export function clearOfflineSession() {
  try { localStorage.removeItem(KEY_CONTACT); } catch { /* ignore */ }
}
