/**
 * Contadores do minuto corrente (monitorização, BACKLOG Fase 15). O amostrador
 * (services/monitoring.service.ts) lê-os e põe-nos a zero a cada minuto.
 */
const counters = { requests: 0, errors5xx: 0, logErrors: 0, errorRoutes: new Map<string, number>() };

/** Rotas com ids trocados por ":id", para os 5xx agruparem por rota e não por recurso. */
export function routeKey(method: string, path: string): string {
  const p = path
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, "/:id")
    .replace(/\/\d+(?=\/|$)/g, "/:n");
  return `${method.toUpperCase()} ${p}`;
}

export function countRequest(method: string, path: string, status: unknown) {
  counters.requests++;
  const code = typeof status === "number" ? status : Number(status) || 200;
  if (code >= 500) {
    counters.errors5xx++;
    const k = routeKey(method, path);
    counters.errorRoutes.set(k, (counters.errorRoutes.get(k) ?? 0) + 1);
  }
}

export function countLogError() {
  counters.logErrors++;
}

/** Devolve o minuto que acabou e recomeça a contagem. */
export function takeCounters() {
  const snap = {
    requests: counters.requests,
    errors5xx: counters.errors5xx,
    logErrors: counters.logErrors,
    errorRoutes: Object.fromEntries(counters.errorRoutes),
  };
  counters.requests = 0; counters.errors5xx = 0; counters.logErrors = 0; counters.errorRoutes.clear();
  return snap;
}
