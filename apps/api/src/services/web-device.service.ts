import { and, eq } from "drizzle-orm";
import type { DB } from "../db";
import { auditLogs, devices } from "../db/schema";
import { onDeviceRegistered } from "./email/tenant-email.service";
import { invalidateDeviceSession } from "../middleware/auth";

/** O que o navegador envia no login da versão web. */
export interface WebDeviceInfo {
  /** Id aleatório guardado no navegador (localStorage). */
  clientId: string;
  /** "Chrome · Windows". */
  name: string;
}

/** id guardado pelo navegador: aleatório, sem dados pessoais. */
export const WEB_CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * A versão web conta como dispositivo: um navegador + o utilizador que entrou. O mesmo navegador
 * com outra pessoa, ou a app desktop no mesmo computador, são dispositivos (sessões) diferentes.
 * Um dispositivo desativado volta a ativo com um novo login com password; os tokens antigos dessa
 * sessão continuam a não valer (tokens_valid_after).
 */
export async function upsertWebDevice(tx: DB, e: {
  tenantId: string; userId: string; sectorId: string | null; info: WebDeviceInfo; ip?: string | null;
}): Promise<string> {
  const name = e.info.name.trim().slice(0, 80) || "Navegador";
  const existing = await tx.query.devices.findFirst({
    where: and(eq(devices.tenantId, e.tenantId), eq(devices.registeredByUserId, e.userId),
      eq(devices.clientId, e.info.clientId), eq(devices.kind, "web")),
    columns: { id: true, status: true },
  });
  if (existing) {
    await tx.update(devices).set({
      name, userAgent: name, sectorId: e.sectorId, lastSeenAt: new Date(),
      ...(existing.status === "active" ? {} : { status: "active", deactivatedAt: null, deactivatedBy: null }),
    }).where(eq(devices.id, existing.id));
    // Reativado: o middleware pode ter o estado "inativo" em cache.
    if (existing.status !== "active") invalidateDeviceSession(existing.id);
    return existing.id;
  }
  const [device] = await tx.insert(devices).values({
    tenantId: e.tenantId, sectorId: e.sectorId, registeredByUserId: e.userId, name, kind: "web",
    clientId: e.info.clientId, userAgent: name, status: "active", lastSeenAt: new Date(),
  }).returning({ id: devices.id });
  await tx.insert(auditLogs).values({
    tenantId: e.tenantId, userId: e.userId, action: "DEVICE_REGISTERED", resource: "devices", resourceId: device.id,
    metadata: JSON.stringify({ name, kind: "web", sectorId: e.sectorId }), ip: e.ip ?? null,
  });
  await onDeviceRegistered(tx, { tenantId: e.tenantId, deviceId: device.id, deviceName: name, userId: e.userId, ip: e.ip });
  return device.id;
}
