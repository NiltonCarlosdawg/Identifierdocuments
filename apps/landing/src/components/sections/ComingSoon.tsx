import { BellRing, MessageCircle, MessageSquareText, ScanText, Sparkles, Stamp } from "lucide-react";
import { Reveal } from "@/components/Reveal";

/**
 * Novidades do DocID 2.0 (publicado a 30/11/2026). O WhatsApp está pronto e activa-se quando a
 * conta da organização for aprovada na Meta (docs/WHATSAPP.md).
 */
const ITEMS = [
  {
    icon: ScanText,
    title: "Leitura de digitalizações (OCR)",
    body: "O texto dos documentos digitalizados é lido em português no próprio computador, sem enviar ficheiros para fora. Uma factura em papel passa a encontrar-se pela pesquisa, palavra a palavra.",
  },
  {
    icon: BellRing,
    title: "Validades e aviso antes de expirar",
    body: "Cliente, NIF, valor e data de validade em cada documento. O DocID avisa por e-mail com a antecedência definida pela organização (30 dias por omissão), a 7 dias e no dia em que um documento expira.",
  },
  {
    icon: Sparkles,
    title: "Campos preenchidos pela IA",
    body: "A inteligência artificial lê o documento e propõe a outra parte, o NIF, o valor e a validade, mostrando a frase de onde tirou cada um. A pessoa confirma antes de gravar.",
  },
  {
    icon: MessageSquareText,
    title: "Pergunte aos seus documentos",
    body: "\"Que contratos com a Construtora Kwanza Norte expiram este ano?\" O assistente responde e indica os documentos de onde veio a resposta, usando só os que cada pessoa pode abrir.",
  },
  {
    icon: Stamp,
    title: "QR carimbado no PDF",
    body: "Ao anexar um PDF, o QR de autenticidade pode ir já impresso no canto da primeira página. E o computador verifica QR mesmo sem internet.",
  },
  {
    icon: MessageCircle,
    title: "Avisos por WhatsApp",
    body: "Documentos a expirar, aprovações pendentes e a licença, também no WhatsApp de quem o pedir, pela API oficial da Meta. Activado quando a conta da organização for aprovada na Meta.",
  },
];

export function ComingSoon() {
  return (
    <section id="novidades" aria-labelledby="novidades-titulo" className="relative bg-docid-surface-low">
      <div className="shell py-24 sm:py-28">
        <Reveal className="max-w-2xl">
          <p className="inline-flex items-center gap-2 rounded-full border border-docid-primary/40 bg-docid-primary/10 px-3 py-1 font-mono text-[11px] uppercase tracking-[0.14em] text-docid-primary">
            Novo no DocID 2.0
          </p>
          <h2 id="novidades-titulo" className="mt-4 text-[clamp(1.9rem,3.8vw,2.9rem)] font-semibold text-docid-text">
            O DocID agora lê, lembra e responde por si.
          </h2>
          <p className="mt-5 text-base leading-relaxed text-docid-muted">
            Disponível já: a aplicação actualiza-se sozinha, ou descarregue o instalador mais abaixo. A inteligência
            artificial só lê o texto dos documentos se o administrador da organização o permitir.
          </p>
        </Reveal>
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {ITEMS.map((it, i) => (
            <Reveal key={it.title} delay={(i % 3) * 0.06}>
              <div className="h-full rounded-[14px] border border-docid-border bg-docid-surface p-6">
                <it.icon className="h-5 w-5 text-docid-primary" aria-hidden="true" />
                <h3 className="mt-4 font-display text-lg font-semibold tracking-tight text-docid-text">{it.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-docid-muted">{it.body}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
