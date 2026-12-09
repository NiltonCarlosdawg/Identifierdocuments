import { Check, ScanLine, ShieldCheck, Workflow } from "lucide-react";
import { Reveal } from "@/components/Reveal";
import { cn } from "@/lib/utils";

function Tile({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("rounded-[14px] border border-docid-border bg-docid-surface p-6 sm:p-7", className)}>
      {children}
    </div>
  );
}

function TileTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="font-display text-lg font-semibold tracking-tight text-docid-text">{children}</h3>;
}

const LOG = [
  { time: "09:42", text: "Ana M. emitiu VL-PROP-2026-1118-001" },
  { time: "09:51", text: "João P. aprovou o acesso · Direcção" },
  { time: "10:03", text: "Carlos T. descarregou contrato-manutencao.pdf" },
];

const CHIPS = ["VL-FAT-2026-1118-118", "VL-CPS-2026-1118-004", "VL-ATA-2026-1117-012"];

export function Features() {
  return (
    <section id="funcionalidades" aria-labelledby="funcionalidades-titulo" className="relative bg-docid-surface-low">
      <div className="shell py-24 sm:py-28">
        <Reveal className="max-w-2xl">
          <h2 id="funcionalidades-titulo" className="text-[clamp(1.9rem,3.8vw,2.9rem)] font-semibold text-docid-text">
            Tudo o que a sua empresa precisa para controlar os documentos
          </h2>
          <p className="mt-5 text-base leading-relaxed text-docid-muted">
            Do momento em que o documento é criado até ao dia em que alguém o confirma lá fora, o DocID guarda cada
            passo. Sem papéis perdidos, sem versões trocadas, sem dúvidas sobre quem fez o quê.
          </p>
        </Reveal>

        <div className="mt-12 grid grid-cols-1 gap-4 lg:grid-cols-12">
          <Reveal className="lg:col-span-7">
            <Tile className="h-full">
              <TileTitle>Um identificador único em cada documento</TileTitle>
              <p className="mt-3 max-w-[46ch] text-sm leading-relaxed text-docid-muted">
                Prefixo da organização, categoria, data de emissão e número de série. A numeração nunca recomeça nem se
                repete, incluindo a das facturas e recibos, mesmo com vários computadores a emitir ao mesmo tempo.
              </p>
              <ul className="mt-6 space-y-2">
                {CHIPS.map((chip, i) => (
                  <li
                    key={chip}
                    className={cn(
                      "flex items-center justify-between gap-4 rounded-lg border border-docid-border px-3.5 py-2.5",
                      i === 0 ? "bg-docid-surface-low" : "bg-transparent",
                    )}
                  >
                    <span className="truncate font-mono text-xs text-docid-text">{chip}</span>
                    <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-docid-muted">
                      {i === 0 ? "activo" : i === 1 ? "pendente" : "restrito"}
                    </span>
                  </li>
                ))}
              </ul>
            </Tile>
          </Reveal>

          <Reveal delay={0.06} className="lg:col-span-5">
            <Tile className="h-full">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-docid-primary" aria-hidden="true" />
                <TileTitle>Auditoria completa</TileTitle>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-docid-muted">
                Quem emitiu, quem aprovou, quem abriu e quem descarregou, com data e hora. O registo não se apaga nem se
                altera, e exporta-se para a auditoria externa.
              </p>
              <ul className="mt-6 divide-y divide-docid-border border-y border-docid-border">
                {LOG.map((entry) => (
                  <li key={entry.time} className="flex gap-3 py-2.5">
                    <span className="shrink-0 font-mono text-[11px] text-docid-muted">{entry.time}</span>
                    <span className="font-mono text-[11px] leading-relaxed text-docid-text">{entry.text}</span>
                  </li>
                ))}
              </ul>
            </Tile>
          </Reveal>

          <Reveal delay={0.04} className="lg:col-span-4">
            <Tile className="h-full">
              <TileTitle>Acesso por sector</TileTitle>
              <p className="mt-3 text-sm leading-relaxed text-docid-muted">
                Cada documento pertence a um sector. Quem está fora vê que ele existe, mas não o conteúdo: os salários
                ficam nos Recursos Humanos e as actas na Direcção.
              </p>
            </Tile>
          </Reveal>

          <Reveal delay={0.08} className="lg:col-span-4">
            <Tile className="h-full">
              <div className="flex items-center gap-2">
                <Workflow className="h-4 w-4 text-docid-primary" aria-hidden="true" />
                <TileTitle>Aprovações</TileTitle>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-docid-muted">
                Pedir acesso, aprovar ou recusar, com aviso por e-mail ao responsável. Aprovar abre o documento e deixa
                a decisão registada.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-docid-muted">
                <span className="rounded border border-docid-border px-1.5 py-1">pedido</span>
                <span aria-hidden="true">→</span>
                <span className="rounded border border-docid-border px-1.5 py-1">aprovação</span>
                <span aria-hidden="true">→</span>
                <span className="rounded border border-docid-border px-1.5 py-1 text-docid-secondary">acesso</span>
              </div>
            </Tile>
          </Reveal>

          <Reveal delay={0.12} className="lg:col-span-4">
            <Tile className="h-full">
              <div className="flex items-center gap-2">
                <ScanLine className="h-4 w-4 text-docid-primary" aria-hidden="true" />
                <TileTitle>Digitalização e IA</TileTitle>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-docid-muted">
                Do scanner directamente para o documento, ou de uma pasta vigiada no computador. A inteligência
                artificial sugere a categoria; a pessoa só confirma.
              </p>
            </Tile>
          </Reveal>

          <Reveal delay={0.16} className="lg:col-span-12">
            <Tile>
              <div className="flex flex-col gap-6 sm:flex-row sm:items-start sm:justify-between">
                <div className="max-w-[52ch]">
                  <TileTitle>Funciona quando a internet falha</TileTitle>
                  <p className="mt-3 text-sm leading-relaxed text-docid-muted">
                    Sem rede, continua a gerar identificadores (incluindo os dos documentos fiscais), anexar e consultar
                    documentos. Cada computador trabalha com uma reserva de números própria e, quando a ligação volta, o
                    DocID envia tudo sozinho, sem números duplicados.
                  </p>
                </div>
                <ol className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] sm:justify-end">
                  {["sem rede", "em fila", "sincronizado"].map((state, i) => (
                    <li key={state} className="flex items-center gap-2">
                      {i > 0 && <span aria-hidden="true" className="text-docid-outline">→</span>}
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded border px-2 py-1",
                          i === 2
                            ? "border-docid-secondary/60 text-docid-secondary"
                            : "border-docid-border text-docid-muted",
                        )}
                      >
                        {i === 2 && <Check className="h-3 w-3" aria-hidden="true" />}
                        {state}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            </Tile>
          </Reveal>
        </div>

        <Reveal delay={0.2} className="mt-14 border-t border-docid-border pt-10">
          <h3 className="font-display text-lg font-semibold tracking-tight text-docid-text">Também incluído</h3>
          <p className="mt-2 max-w-[62ch] text-sm leading-relaxed text-docid-muted">
            Para além das funcionalidades acima, o DocID inclui o seguinte.
          </p>
          <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[
              { title: "Assinaturas electrónicas", body: "Membros da organização assinam documentos; o certificado PDF comprova quem assinou e quando." },
              { title: "Fluxos de aprovação configuráveis", body: "Etapas por papel ou pessoa, com prazo e escalonamento automático quando atrasa." },
              { title: "Captura automática por e-mail", body: "Os documentos enviados para uma caixa dedicada entram no DocID sem intervenção manual." },
              { title: "Integrações por webhook", body: "Notifique sistemas externos (ERP, faturação, n8n) quando um documento muda de estado." },
              { title: "Políticas de retenção e legal hold", body: "Prazos por categoria e bloqueio de apagamento para auditorias e processos legais." },
              { title: "Relatórios mensais", body: "Exportação CSV por mês, para administradores, com os documentos e identificadores emitidos." },
              { title: "Pagamentos Multicaixa", body: "Confirmação automática da subscrição quando o pagamento é recebido." },
              { title: "Assistente com citações", body: "Responde a perguntas sobre os documentos e indica a página e o trecho de onde veio." },
            ].map((item) => (
              <li key={item.title} className="rounded-[14px] border border-docid-border bg-docid-surface p-5">
                <h4 className="font-display text-base font-semibold tracking-tight text-docid-text">{item.title}</h4>
                <p className="mt-2 text-sm leading-relaxed text-docid-muted">{item.body}</p>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}
