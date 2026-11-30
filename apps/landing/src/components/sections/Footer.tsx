import DoodleCrewFooter from "@/components/ui/doodle-crew-footer";
import { DOWNLOADS } from "@/components/ui/download-section";

const STATUS_PAGE = "/estado/";

const CREW = [
  {
    kind: "clerk" as const,
    letter: 0,
    seat: "front" as const,
    offset: -0.5,
    name: "Clara",
    says: "Ficha atualizada.",
  },
  {
    kind: "analyst" as const,
    letter: 2,
    seat: "top" as const,
    offset: 0.05,
    name: "Rui",
    says: "Tudo auditado.",
  },
  {
    kind: "worker" as const,
    letter: 4,
    seat: "front" as const,
    offset: 0.45,
    flip: true,
    name: "Aónio",
    says: "Documentos registados.",
  },
];

export function Footer() {
  return (
    <DoodleCrewFooter
      wordmark="DOCID"
      brand="DocID"
      blurb="Gestão documental para empresas angolanas. Identificadores únicos, acesso por sector e auditoria por organização."
      tagline="Gestão documental para empresas angolanas: cada documento com dono, rasto e prova de origem."
      columns={[
        {
          title: "Produto",
          links: [
            { label: "Produto", href: "#produto" },
            { label: "Funcionalidades", href: "#funcionalidades" },
            { label: "QR de autenticidade", href: "#autenticidade" },
            { label: "Segurança", href: "#seguranca" },
            { label: "Novo no DocID 2.0", href: "#novidades" },
            { label: "Planos", href: "#planos" },
            { label: "Perguntas", href: "#perguntas" },
          ],
        },
        {
          title: "Descarregar",
          links: [
            { label: "Windows · instalador", href: DOWNLOADS.installer.href },
            { label: "Verificar um documento", href: "/v/" },
            { label: "Estado do serviço", href: STATUS_PAGE },
          ],
        },
      ]}
      actions={[
        { label: "Ver o produto", href: "#produto", icon: "paper", variant: "outline" },
        { label: "Descarregar para Windows", href: DOWNLOADS.installer.href, icon: "laptop", variant: "solid" },
      ]}
      copyright="© 2026 MilVendas · Luanda, Angola"
      legal={[]}
      socials={[]}
      crew={CREW}
      doodles={["paper", "folder", "laptop", "check"]}
      doodleCount={10}
      preset="paper"
      palette={{ background: "#f8f9fa", ink: "#14171c", accent: "#2563eb" }}
      fontFamily='Archivo, Inter, "Helvetica Neue", Helvetica, Arial, sans-serif'
      serifFamily='Inter, ui-sans-serif, system-ui, sans-serif'
      height="680px"
    />
  );
}
