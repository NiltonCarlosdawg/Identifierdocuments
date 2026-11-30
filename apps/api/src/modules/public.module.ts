import Elysia from "elysia";
import { getPublicStatus } from "../services/status-page.service";
import { Type as t } from "@sinclair/typebox";
import { publicKeyList } from "../services/qr.service";
import { revocationList, verifyPublic } from "../services/qr-verify.service";
import { checkRateLimit } from "../middleware/rateLimit";
import { getClientIp } from "../lib/ip";

/**
 * Endpoints públicos, sem autenticação (QR de autenticidade). Só dados públicos ou o mínimo para
 * verificar um QR que se tem na mão: nada aqui deixa listar documentos, organizações ou pessoas.
 */
export const publicModule = new (Elysia as any)({ prefix: "/public" })
  // Estado do serviço para a página pública docid.milvendas.ao/estado (90 dias, sem detalhes internos).
  .get("/status", async ({ set }: any) => {
    set.headers["cache-control"] = "public, max-age=60";
    return { data: await getPublicStatus() };
  }, { detail: { summary: "Estado do serviço (página pública)", tags: ["Público"] } })

  // Chaves públicas que assinam os QR. Os verificadores guardam-nas para verificar sem rede.
  .get("/keys", async ({ set }: any) => {
    set.headers["cache-control"] = "public, max-age=3600";
    return { data: await publicKeyList() };
  }, { detail: { summary: "Chaves públicas dos QR de autenticidade", tags: ["Público"] } })

  // Verificar um QR (o texto "DID1:…" ou o endereço inteiro) e, opcionalmente, um ficheiro pelo
  // SHA-256 que o navegador calculou. Nunca aceita só o identificador.
  .post("/verify", async ({ body, request, set }: any) => {
    if (!(await checkRateLimit(`qr-verify:${getClientIp(request)}`, 30, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiadas verificações. Tente daqui a um minuto." } };
    }
    set.headers["cache-control"] = "no-store";
    return { data: await verifyPublic({ qr: body.qr, fileSha256: body.fileSha256 }) };
  }, {
    body: t.Object({
      qr: t.String({ minLength: 5, maxLength: 1500 }),
      fileSha256: t.Optional(t.String({ minLength: 64, maxLength: 64 })),
    }),
    detail: { summary: "Verificar um QR de autenticidade", tags: ["Público"] },
  })

  // Para verificar sem rede: SHA-256 dos identificadores revogados (nunca em claro).
  .get("/revocations", async ({ set }: any) => {
    set.headers["cache-control"] = "public, max-age=600";
    return { data: await revocationList() };
  }, { detail: { summary: "Lista de revogados para verificação sem rede", tags: ["Público"] } });
