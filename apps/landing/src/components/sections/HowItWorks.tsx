import { Reveal } from "@/components/Reveal";

const STEPS = [
  {
    title: "Instale e crie a organização",
    body: "Descarregue o instalador para Windows ou Linux, crie a organização e convide a equipa por sector. Os primeiros 14 dias são gratuitos.",
  },
  {
    title: "Emita e anexe",
    body: "Escolha a categoria e o identificador é gerado na hora. Anexe o ficheiro, digitalize ou deixe o DocID apanhá-lo de uma pasta.",
  },
  {
    title: "Aprove, partilhe e prove",
    body: "O responsável aprova o acesso, a auditoria regista tudo e o QR deixa qualquer pessoa confirmar que o documento é verdadeiro.",
  },
];

export function HowItWorks() {
  return (
    <section aria-labelledby="como-funciona-titulo" className="relative bg-docid-bg">
      <div className="shell py-24 sm:py-28">
        <Reveal className="max-w-2xl">
          <h2 id="como-funciona-titulo" className="text-[clamp(1.9rem,3.8vw,2.9rem)] font-semibold text-docid-text">
            Do instalador ao primeiro documento em minutos
          </h2>
          <p className="mt-5 text-base leading-relaxed text-docid-muted">
            Sem servidores para comprar nem técnicos para contratar. Três passos e a empresa está a trabalhar.
          </p>
        </Reveal>

        <ol className="mt-14 grid gap-10 border-t border-docid-border pt-10 sm:grid-cols-3 sm:gap-8">
          {STEPS.map((step, i) => (
            <li key={step.title}>
              <Reveal delay={i * 0.08}>
                <span className="font-mono text-xs text-docid-muted">{String(i + 1).padStart(2, "0")}</span>
                <h3 className="mt-3 font-display text-lg font-semibold tracking-tight text-docid-text">{step.title}</h3>
                <p className="mt-2 max-w-[36ch] text-sm leading-relaxed text-docid-muted">{step.body}</p>
              </Reveal>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
