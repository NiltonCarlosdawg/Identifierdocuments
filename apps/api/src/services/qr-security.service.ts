/**
 * QR, semana 5 (reforço): contar as verificações públicas falhadas e alertar a plataforma.
 *
 * - `not_registered`: a assinatura é válida e de uma chave nossa, mas o QR não está no registo
 *   (`identifier_qr_issues`). Só acontece se alguém tiver a chave privada: alerta urgente
 *   imediato (no máximo um por hora e por chave). Ver docs/QR_AUTENTICIDADE.md → "Chave comprometida".
 * - `bad_signature` acima de QR_FORGERY_ALERT_THRESHOLD por dia (50 por omissão): alguém anda a
 *   tentar falsificar QR; um alerta por dia.
 *
 * Os alertas vão para um ficheiro em MONITOR_DIR/api-alerts/ que o scripts/monitor.sh entrega
 * pelos canais da monitorização (Telegram, ntfy, e-mail) na volta seguinte (até 1 minuto).
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { DB } from "../db";
import { qrVerifyFailures } from "../db/schema";
import { logger } from "../lib/logger";
import { monitorDir } from "./monitoring.service";

export type FailureReason = "malformed" | "bad_signature" | "unknown_key" | "not_registered" | "identifier_mismatch";

/** Motivo do checkQr → motivo contado. */
export function failureReason(checkReason: string): FailureReason {
  if (checkReason === "bad_signature") return "bad_signature";
  if (checkReason === "unknown_key") return "unknown_key";
  return "malformed";
}

const dayOf = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Luanda", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const threshold = () => Math.max(1, Number(process.env.QR_FORGERY_ALERT_THRESHOLD) || 50);

/** Escreve o alerta para o monitor.sh (escrita atómica: ficheiro temporário + rename). */
export async function raisePlatformAlert(level: "urgent" | "info", title: string, message: string, dir = monitorDir()): Promise<void> {
  const d = join(dir, "api-alerts");
  await mkdir(d, { recursive: true });
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await writeFile(join(d, `${name}.tmp`), `${level}\n${title.replace(/\n/g, " ")}\n${message}\n`);
  await rename(join(d, `${name}.tmp`), join(d, `${name}.alert`));
}

const lastStolenAlert = new Map<string, number>();

/** Conta a falha (dentro da transacção da verificação pública) e alerta quando é caso disso. */
export async function recordVerifyFailure(tx: DB, reason: FailureReason, ctx: { kid?: string; identifier?: string } = {}, now = new Date()): Promise<void> {
  const [row] = await tx.insert(qrVerifyFailures).values({ day: dayOf(now), reason, count: 1 })
    .onConflictDoUpdate({ target: [qrVerifyFailures.day, qrVerifyFailures.reason], set: { count: sql`${qrVerifyFailures.count} + 1` } })
    .returning({ count: qrVerifyFailures.count });
  try {
    if (reason === "not_registered") {
      const key = ctx.kid ?? "?";
      if (now.getTime() - (lastStolenAlert.get(key) ?? 0) > 3600_000) {
        lastStolenAlert.set(key, now.getTime());
        await raisePlatformAlert("urgent", "QR: assinatura válida fora do registo",
          `Um QR com assinatura válida da chave ${key} não foi emitido pelo DocID${ctx.identifier ? ` (diz ser ${ctx.identifier})` : ""}. `
          + "A chave privada pode ter sido roubada: siga docs/QR_AUTENTICIDADE.md → Chave comprometida.");
      }
    } else if (reason === "bad_signature" && row?.count === threshold()) {
      await raisePlatformAlert("info", "QR: muitas assinaturas inválidas hoje",
        `${row.count} verificações de QR com assinatura inválida hoje. Pode haver alguém a tentar falsificar documentos com QR do DocID.`);
    }
  } catch (err) {
    logger.error({ err, reason }, "[QR] não consegui escrever o alerta de segurança");
  }
}
