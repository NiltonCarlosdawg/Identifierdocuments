import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL!;
export const queryClient = postgres(connectionString, { prepare: false });
export const db = drizzle(queryClient, { schema });
// Pool para leituras cross-tenant (painel provedora, checkout público, jobs):
// liga o GUC app.auth_lookup por conexão, como as funções SECURITY DEFINER
// fazem com SET LOCAL — sem ele as policies RLS escondem organizations/users.
export const lookupClient = postgres(connectionString, {
  prepare: false,
  connection: { "app.auth_lookup": "on" },
});
export const lookupDb = drizzle(lookupClient, { schema });
// Job diário: descobre só quais as organizações com trabalho a fazer (pedidos de assinatura fora
// do prazo, políticas de retenção activas). O trabalho em si corre sempre dentro de withTenant.
export const workerClient = postgres(connectionString, {
  prepare: false,
  connection: { "app.signature_worker": "on", "app.retention_worker": "on", "app.webhook_worker": "on" },
});
export const workerDb = drizzle(workerClient, { schema });
export { schema };
export type DB = typeof db;
