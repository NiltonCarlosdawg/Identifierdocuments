import { ArrowUpRight, Camera, FileCheck2, QrCode, ShieldAlert, WifiOff } from "lucide-react";
import { Reveal } from "@/components/Reveal";

const POINTS = [
  {
    icon: Camera,
    title: "Basta a câmara do telemóvel",
    body: "Quem recebe o documento lê o QR e vê na hora se é válido, quem o emitiu, o tipo e a data. Sem instalar nada e sem criar conta.",
  },
  {
    icon: ShieldAlert,
    title: "Revogado ou substituído, fica à vista",
    body: "Se a empresa anular um documento ou emitir uma versão nova, quem ler o QR antigo fica a saber. Uma declaração cancelada deixa de servir.",
  },
  {
    icon: FileCheck2,
    title: "Confirma também o ficheiro",
    body: "Recebeu o PDF por e-mail ou WhatsApp? A página compara-o com o original registado. O ficheiro não sai do aparelho de quem verifica.",
  },
  {
    icon: WifiOff,
    title: "Funciona sem internet",
    body: "Instalada no telemóvel, a página de verificação confirma a assinatura mesmo sem rede, num balcão, numa obra ou numa fronteira.",
  },
];

/** QR de autenticidade: o diferencial que qualquer pessoa de fora da empresa pode usar. */
export function Authenticity() {
  return (
    <section id="autenticidade" aria-labelledby="autenticidade-titulo" className="relative bg-docid-bg">
      <div className="shell grid gap-14 py-24 sm:py-28 lg:grid-cols-[1.05fr_0.95fr] lg:items-center">
        <div>
          <Reveal>
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-docid-primary">QR de autenticidade</p>
            <h2 id="autenticidade-titulo" className="mt-3 text-[clamp(1.9rem,3.8vw,2.9rem)] font-semibold text-docid-text">
              Um documento falso descobre-se em dez segundos.
            </h2>
            <p className="mt-6 max-w-[58ch] text-base leading-relaxed text-docid-muted">
              Cada documento do DocID pode levar um QR assinado digitalmente com a mesma tecnologia do certificado digital
              COVID da União Europeia. Bancos, clientes, escolas ou serviços públicos confirmam que o documento é
              verdadeiro e continua válido, sem telefonar a ninguém. O conteúdo nunca é mostrado.
            </p>
          </Reveal>
          <dl className="mt-10 grid gap-8 sm:grid-cols-2">
            {POINTS.map((p, i) => (
              <Reveal key={p.title} delay={i * 0.06}>
                <dt className="flex items-center gap-2 font-display text-base font-semibold tracking-tight text-docid-text">
                  <p.icon className="h-4 w-4 shrink-0 text-docid-primary" aria-hidden="true" />
                  {p.title}
                </dt>
                <dd className="mt-2 text-sm leading-relaxed text-docid-muted">{p.body}</dd>
              </Reveal>
            ))}
          </dl>
          <Reveal delay={0.2} className="mt-10">
            <a href="/v/" className="btn-ghost px-5">
              Abrir o verificador
              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </a>
          </Reveal>
        </div>

        <Reveal delay={0.1}>
          <figure className="mx-auto max-w-sm rounded-2xl border border-docid-border bg-docid-surface p-6">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-docid-surface-low">
                <QrCode className="h-6 w-6 text-docid-text" aria-hidden="true" />
              </span>
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-docid-muted">docid.milvendas.ao/v</p>
                <p className="text-sm font-semibold text-docid-text">Verificar documento</p>
              </div>
            </div>
            <div className="mt-5 rounded-xl border-2 border-docid-secondary bg-docid-secondary/10 p-4">
              <p className="font-semibold text-docid-secondary">Documento válido</p>
              <p className="mt-1 text-xs text-docid-text">Emitido pelo DocID para a organização indicada e continua válido.</p>
            </div>
            <dl className="mt-4 divide-y divide-docid-border text-sm">
              {[
                ["Identificador", "VL-DEC-2026-1118-031"],
                ["Emitido por", "Mil Vendas, Lda"],
                ["Tipo", "Declaração de Vínculo"],
                ["Data de emissão", "18 de Novembro de 2026"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 py-2.5">
                  <dt className="text-docid-muted">{k}</dt>
                  <dd className={k === "Identificador" ? "font-mono text-xs font-semibold text-docid-text" : "font-semibold text-docid-text"}>{v}</dd>
                </div>
              ))}
            </dl>
            <figcaption className="mt-3 font-mono text-[10px] uppercase tracking-[0.14em] text-docid-muted">Exemplo · dados ilustrativos</figcaption>
          </figure>
        </Reveal>
      </div>
    </section>
  );
}
