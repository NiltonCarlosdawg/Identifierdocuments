const BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "http://127.0.0.1:3002";
const TOKEN_KEY = "docid-provider-token";
const PLATFORM_TOKEN_KEY = "docid-platform-token";

const messageFor = (status: number) =>
  status === 401 ? "A sua sessão terminou. Entre novamente."
  : status === 429 ? "Muitas tentativas. Aguarde um momento."
  : "Não foi possível concluir o pedido. Tente novamente.";

class ApiError extends Error {}

export const friendlyError = (e: unknown) =>
  e instanceof ApiError ? e.message : "Não foi possível concluir o pedido. Tente novamente.";

export type Plan = {
  id: string; name: string; price: number; maxUsers: number;
  monthlyOnlineIdentifiers: number; offlineBudgetPerMachine: number;
  /** Identificadores por utilizador e por mês; null = sem limite por utilizador. */
  monthlyIdentifiersPerUser: number | null;
  /** E-mails por mês da organização; null = sem limite. */
  monthlyEmails: number | null;
  /** Funcionalidades incluídas (catálogo em GET /provider/plan-features). */
  features: string[];
  isFree: boolean; active: boolean;
};

export type PlanFeatureInfo = { key: string; name: string; description: string };

export type PlanDraft = Pick<Plan, "name" | "price" | "maxUsers" | "monthlyOnlineIdentifiers" | "offlineBudgetPerMachine" | "monthlyIdentifiersPerUser" | "monthlyEmails" | "features"> & { id?: string; active?: boolean };

export type Order = {
  id: string; tenantId: string | null; planId: string; paymentMethod: string;
  phone: string | null; contactEmail: string | null; status: "pending" | "approved" | "rejected";
  rejectReason: string | null; createdAt: string; tenantName: string; planName: string;
  /** Pedido de quem ainda não tem conta: sem organização, com o nome da empresa. */
  isNewCustomer?: boolean; companyName?: string | null; contactName?: string | null;
};

export type Tenant = {
  id: string; name: string; slug: string; planName: string;
  expiresAt: string | null; userCount: number; status: string;
};

export type License = {
  tenantId: string; tenantName: string; licenseNumber: string | null;
  state: string; status: string | null; maxUsers: number | null;
  validUntil: string | null; planName: string | null; activeUsers: number;
};

export type PlatformLicense = {
  organizationId: string; name: string; slug: string; licenseNumber: string;
  licenseIssuedAt: string; plan: string; status: string;
  state: "active" | "grace" | "expired" | "suspended"; canWrite: boolean;
  validUntil: string | null; graceUntil: string | null; daysLeft: number | null;
  maxUsers: number | null; activeUsers: number; createdAt: string;
};

/** GET /platform/status — monitorização própria (watchdog + métricas da API). */
export type ServiceStatus = {
  state: "up" | "down" | "unknown";
  lastProbe: { ts: string; ok: boolean; ms: number } | null;
  since: string | null;
  uptime: { last24h: number | null; last30d: number | null };
  latencyMs24h: { p50: number | null; p95: number | null };
  last24h: { requests: number; errors5xx: number; logErrors: number };
  incidents: Array<{ start: string; end: string | null; durationS: number | null; reason: string | null; maintenance: boolean }>;
  restarts: Array<{ ts: string; kind: "restart" | "start"; reason: string | null }>;
  actions: Array<{ ts: string; reason: string | null }>;
  maintenanceUntil: string | null;
  restartPending: boolean;
  backup: { ts: string; file: string; bytes: number; offsite: boolean } | null;
  restoreTest: { ts: string; source: string; tables: number; rows: number } | null;
  metrics: Array<{ ts: string; rssMb: number; cpuPct: number; requests: number; errors5xx: number; logErrors: number; queueWaiting: number | null; errorRoutes: Record<string, number> }>;
};

export type PlatformLicensePatch = {
  plan?: string; validUntil?: string | null; extendDays?: number;
  maxUsers?: number | null; status?: "active" | "suspended";
};

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string) => localStorage.setItem(TOKEN_KEY, token);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export const getPlatformToken = () => localStorage.getItem(PLATFORM_TOKEN_KEY);
export const setPlatformToken = (token: string) => localStorage.setItem(PLATFORM_TOKEN_KEY, token);
export const clearPlatformToken = () => localStorage.removeItem(PLATFORM_TOKEN_KEY);

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.body) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, { ...init, headers });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (res.status === 401) clearToken();
    throw new ApiError(messageFor(res.status));
  }
  return body as T;
}

// A chave da plataforma é distinta da sessão da provedora: um 401 aqui não invalida a sessão.
async function platformRequest<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  headers["x-platform-admin-token"] = token;
  if (init.body) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, { ...init, headers });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(messageFor(res.status));
  return body as T;
}

export const api = {
  login: (email: string, password: string) =>
    request<{ token: string }>("/provider/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  plans: () => request<{ plans: Plan[] }>("/provider/plans"),
  planFeatures: () => request<{ data: PlanFeatureInfo[] }>("/provider/plan-features"),
  savePlan: (plan: PlanDraft) =>
    request<Plan>(plan.id ? `/provider/plans/${plan.id}` : "/provider/plans", {
      method: plan.id ? "PUT" : "POST",
      body: JSON.stringify(plan),
    }),
  orders: () => request<Order[]>("/provider/orders"),
  approveOrder: (id: string) => request<{ orderId: string }>(`/provider/orders/${id}/approve`, { method: "POST" }),
  rejectOrder: (id: string, reason: string) => request<{ orderId: string }>(`/provider/orders/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
  tenants: () => request<Tenant[]>("/provider/tenants"),
  setTenantStatus: (id: string, action: "suspend" | "reactivate") =>
    request<{ id: string; status: string }>(`/provider/tenants/${id}/${action}`, { method: "POST" }),
  licenses: () => request<License[]>("/provider/licenses"),
  updateLicense: (number: string, patch: Record<string, unknown>) =>
    request<{ updated: boolean }>(`/provider/licenses/${encodeURIComponent(number)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  platformLicenses: (token: string) =>
    platformRequest<{ data: PlatformLicense[]; meta: { total: number } }>("/platform/licenses", token),
  platformLicense: (token: string, number: string) =>
    platformRequest<{ data: PlatformLicense }>(`/platform/licenses/${encodeURIComponent(number)}`, token),
  serviceStatus: (token: string) => platformRequest<{ data: ServiceStatus }>("/platform/status", token),
  restartService: (token: string) => platformRequest<{ data: { requested: boolean } }>("/platform/service/restart", token, { method: "POST" }),
  setMaintenance: (token: string, minutes: number) =>
    platformRequest<{ data: { maintenanceUntil: string | null } }>("/platform/service/maintenance", token, { method: "POST", body: JSON.stringify({ minutes }) }),
  serviceLog: (token: string, lines = 200) => platformRequest<{ data: { lines: string[]; sizeBytes: number } }>(`/platform/service/log?lines=${lines}`, token),
  updatePlatformLicense: (token: string, number: string, patch: PlatformLicensePatch) =>
    platformRequest<{ data: PlatformLicense }>(`/platform/licenses/${encodeURIComponent(number)}`, token, { method: "PATCH", body: JSON.stringify(patch) }),
};
