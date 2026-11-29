import Elysia from "elysia";
import { publicKeyList } from "../services/qr.service";

/**
 * Endpoints públicos, sem autenticação (QR de autenticidade). Só dados públicos: nada aqui
 * revela documentos, organizações ou utilizadores.
 */
export const publicModule = new (Elysia as any)({ prefix: "/public" })
  // Chaves públicas que assinam os QR. Os verificadores guardam-nas para verificar sem rede.
  .get("/keys", async ({ set }: any) => {
    set.headers["cache-control"] = "public, max-age=3600";
    return { data: await publicKeyList() };
  }, { detail: { summary: "Chaves públicas dos QR de autenticidade", tags: ["Público"] } });
