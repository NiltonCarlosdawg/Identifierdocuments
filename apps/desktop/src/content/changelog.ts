/**
 * Notas de cada versão, mostradas na janela "Novidades" depois de uma actualização.
 * Escritas para quem usa a app (não para programadores), da mais recente para a mais antiga.
 *
 * Ao subir a versão (scripts/bump-desktop-version.sh), acrescente aqui a entrada da versão nova:
 * o teste whats-new.test.ts falha se a versão do package.json não tiver notas.
 */
export interface ReleaseNotes {
  version: string;
  /** AAAA-MM-DD */
  date: string;
  /** Uma frase que resume a versão. */
  summary: string;
  features: string[];
  fixes: string[];
}

export const CHANGELOG: ReleaseNotes[] = [
  {
    version: "2.0.0",
    date: "2026-11-30",
    summary: "O DocID passa a ler os seus documentos, a lembrar-se das validades e a responder às suas perguntas.",
    features: [
      "Leitura de digitalizações (OCR): o texto dos PDF digitalizados e das imagens é lido em português, neste computador e sem enviar ficheiros para fora. A pesquisa dos Documentos passa a encontrar palavras dentro dos documentos, marcadas com \"no texto\".",
      "Dados do documento: outra parte, NIF, valor e data de validade em cada documento, no painel do documento. Filtre por validade (a expirar, expirados) e receba um e-mail 30 dias antes, 7 dias antes e no dia em que um documento expira.",
      "\"Sugerir\": o DocID lê o documento e preenche a outra parte, o NIF, o valor e a validade, mostrando a frase de onde tirou cada um. Confirme antes de guardar.",
      "Assistente (no menu): pergunte, por exemplo, \"Que contratos expiram este ano?\". A resposta indica os documentos de onde veio, e só usa os que pode abrir.",
      "Verificar QR (no menu): cole a ligação ou escolha uma imagem ou PDF para confirmar se um documento com QR do DocID é autêntico, também sem internet.",
      "Ao anexar um PDF, pode carimbar o QR de autenticidade no canto da primeira página.",
      "Administradores: em Configurações → Organização decidem se o assistente de inteligência artificial pode ler o texto dos documentos (desligado por omissão).",
    ],
    fixes: [
      "A sugestão de categoria passa a funcionar também com documentos digitalizados.",
    ],
  },
  {
    version: "1.2.12",
    date: "2026-11-30",
    summary: "QR de autenticidade: qualquer pessoa confirma com o telemóvel que um documento é verdadeiro.",
    features: [
      "Novo QR de autenticidade nos detalhes de cada identificador e no painel do documento: mostrar, imprimir uma etiqueta de 3 cm, descarregar em PNG ou SVG e copiar a ligação.",
      "Quem ler o QR com o telemóvel abre docid.milvendas.ao/v e vê se o documento é válido, a organização que o emitiu, o tipo e as datas. O conteúdo nunca é mostrado.",
      "Quem recebeu o documento em ficheiro pode confirmar na mesma página que é igual ao registado. O ficheiro não sai do aparelho de quem verifica.",
      "Administradores: revogar um documento (quem ler o QR passa a ver \"revogado\"), indicar o documento que o substitui e reemitir o QR.",
      "Esta janela: depois de cada actualização mostra o que mudou, e pode voltar a abri-la em Novidades, no menu do seu nome.",
    ],
    fixes: [],
  },
  {
    version: "1.2.11",
    date: "2026-11-29",
    summary: "Mais controlo sobre as sessões abertas.",
    features: [
      "Perfil → Sessões: \"Sair de todos os dispositivos\" termina a sua sessão em todos os computadores, por exemplo se perdeu um portátil.",
      "Utilizadores: o administrador pode terminar as sessões de um colaborador em todos os computadores, com o botão \"Terminar sessões\".",
    ],
    fixes: [
      "Configurações → Organização deixou de mostrar a licença duas vezes, com dois números diferentes.",
    ],
  },
  {
    version: "1.2.10",
    date: "2026-11-28",
    summary: "Nova tela de Documentos e vista de Perfis para os Recursos Humanos.",
    features: [
      "Documentos: nova tela com a lista de um lado e os detalhes do documento seleccionado do outro, a ocupar o espaço livre do ecrã.",
      "Pré-visualização da primeira página do documento, como uma folha, à semelhança do Word Online.",
      "Perfis: uma vista por colaborador com todos os seus documentos, para os Recursos Humanos.",
    ],
    fixes: [
      "As pré-visualizações dos documentos passaram a funcionar dentro da aplicação.",
    ],
  },
];
