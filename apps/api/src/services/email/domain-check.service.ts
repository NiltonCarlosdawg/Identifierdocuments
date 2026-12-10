/**
 * Verificação do domínio do remetente: SPF, DMARC e DKIM (0066+).
 *
 * Sem estes registos no DNS, muitos servidores põem o e-mail em spam ou recusam-no.
 * A verificação só lê o DNS público; não muda nada. O resultado é um guia para o
 * administrador, não um bloqueio: o envio continua a funcionar como antes.
 */
import { promises as dns } from "node:dns";

export interface DnsResolver {
  resolveTxt(name: string): Promise<string[][]>;
}

export interface DomainCheck {
  domain: string;
  spf: { ok: boolean; record: string | null };
  dmarc: { ok: boolean; record: string | null; policy: string | null };
  dkim: { ok: boolean; selectors: string[] };
}

/** Selectores DKIM mais usados pelos fornecedores e pelo alojamento próprio. */
export const DKIM_SELECTORS = [
  "resend", "sendgrid", "s1", "s2", "google", "default", "mail", "k1", "selector1", "selector2",
];

/** `notificacoes@empresa.ao` → `empresa.ao`; devolve null se não for um domínio simples. */
export function domainFromEmail(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return isDomain(domain) ? domain : null;
}

export function isDomain(value: string): boolean {
  return /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value);
}

/** Junta os pedaços de um TXT e devolve o registo SPF, se existir. */
export function findSpf(chunks: string[]): string | null {
  return chunks.map((c) => c.trim()).find((c) => /^v=spf1(\s|$)/i.test(c)) ?? null;
}

/** Registo DMARC e a política (`p=`). */
export function findDmarc(chunks: string[]): { record: string; policy: string | null } | null {
  const record = chunks.map((c) => c.trim()).find((c) => /^v=DMARC1(\s|;|$)/i.test(c));
  if (!record) return null;
  const policy = record.match(/(?:^|;)\s*p\s*=\s*(none|quarantine|reject)/i)?.[1]?.toLowerCase() ?? null;
  return { record, policy };
}

async function txt(resolver: DnsResolver, name: string): Promise<string[]> {
  try {
    const rows = await Promise.race([
      resolver.resolveTxt(name),
      new Promise<string[][]>((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
    ]);
    return rows.map((chunks) => chunks.join(""));
  } catch {
    return []; // NXDOMAIN ou tempo esgotado: conta como "não encontrado"
  }
}

export async function checkEmailDomain(domain: string, resolver: DnsResolver = dns): Promise<DomainCheck> {
  if (!isDomain(domain)) throw new Error("Domínio inválido.");
  const [root, dmarcTxt, ...dkimTxt] = await Promise.all([
    txt(resolver, domain),
    txt(resolver, `_dmarc.${domain}`),
    ...DKIM_SELECTORS.map((s) => txt(resolver, `${s}._domainkey.${domain}`)),
  ]);

  const dmarc = findDmarc(dmarcTxt);
  const spf = findSpf(root);
  const selectors = DKIM_SELECTORS.filter((_, i) => dkimTxt[i].some((r) => /(^|;|\s)p\s*=/.test(r)));
  return {
    domain,
    spf: { ok: Boolean(spf), record: spf },
    dmarc: { ok: Boolean(dmarc), record: dmarc?.record ?? null, policy: dmarc?.policy ?? null },
    dkim: { ok: selectors.length > 0, selectors },
  };
}
