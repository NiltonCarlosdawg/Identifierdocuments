/** Verificação SPF/DKIM/DMARC (leitura de DNS, com um resolver falso). */
import { describe, expect, test } from "bun:test";
import {
  checkEmailDomain, domainFromEmail, findDmarc, findSpf, isDomain, type DnsResolver,
} from "../services/email/domain-check.service";

const resolver = (records: Record<string, string[][]>): DnsResolver => ({
  resolveTxt: async (name) => {
    if (!(name in records)) throw new Error("NXDOMAIN");
    return records[name];
  },
});

describe("domínio do remetente", () => {
  test("extrai o domínio e recusa valores que não são domínio", () => {
    expect(domainFromEmail("Alertas@Empresa.AO")).toBe("empresa.ao");
    expect(domainFromEmail("sem-arroba")).toBeNull();
    expect(domainFromEmail("a@localhost")).toBeNull();
    expect(isDomain("empresa.ao")).toBe(true);
    expect(isDomain("-empresa.ao")).toBe(false);
  });

  test("lê SPF e DMARC mesmo quando o TXT vem em pedaços", () => {
    expect(findSpf(["v=spf1 include:_spf.google.com ~all"])).toContain("v=spf1");
    expect(findSpf(["google-site-verification=1"])).toBeNull();
    const d = findDmarc(["v=DMARC1; p=quarantine; rua=mailto:d@empresa.ao"]);
    expect(d?.policy).toBe("quarantine");
    expect(findDmarc(["v=spf1 -all"])).toBeNull();
  });

  test("domínio completo: SPF, DMARC e DKIM", async () => {
    const r = await checkEmailDomain("empresa.ao", resolver({
      "empresa.ao": [["v=spf1 include:resend.com ", "-all"]],
      "_dmarc.empresa.ao": [["v=DMARC1; p=reject"]],
      "resend._domainkey.empresa.ao": [["v=DKIM1; k=rsa; p=MIGf..."]],
      "s1._domainkey.empresa.ao": [["v=DKIM1; p=MIIB..."]],
    }));
    expect(r.spf.ok).toBe(true);
    expect(r.spf.record).toContain("include:resend.com");
    expect(r.dmarc).toMatchObject({ ok: true, policy: "reject" });
    expect(r.dkim.ok).toBe(true);
    expect(r.dkim.selectors).toEqual(["resend", "s1"]);
  });

  test("sem registos: tudo em falta, sem erro", async () => {
    const r = await checkEmailDomain("sem-registos.ao", resolver({}));
    expect(r.spf.ok).toBe(false);
    expect(r.dmarc).toMatchObject({ ok: false, policy: null });
    expect(r.dkim).toEqual({ ok: false, selectors: [] });
  });

  test("um TXT que não é SPF não conta", async () => {
    const r = await checkEmailDomain("empresa.ao", resolver({
      "empresa.ao": [["google-site-verification=abc"]],
    }));
    expect(r.spf).toEqual({ ok: false, record: null });
  });
});
