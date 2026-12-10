/**
 * Notas de cada versão, mostradas na janela "Novidades" depois de uma atualização.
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
    version: "2.2.2",
    date: "2026-12-09",
    summary: "Documentos que só o criador vê e identificadores gerados sem sair do envio de ficheiros.",
    features: [
      "Gerar identificador: nova opção \"Só o criador\" na visibilidade. O documento fica visível apenas para quem o criou e para as pessoas com quem o partilhou; o setor não dá acesso.",
      "Anexar documentos em lote: os ficheiros que ainda não têm identificador recebem um automaticamente ao enviar, sem preencher um a um.",
      "O aviso de validade explica que a antecedência do primeiro aviso é a que a organização definiu (30 dias por omissão), e que os avisos a 7 dias e no dia da expiração são sempre enviados.",
    ],
    fixes: [],
  },
  {
    version: "2.2.1",
    date: "2026-12-09",
    summary: "Filtro de visibilidade creator_only e atualizações de landing page.",
    features: [
      "Visibilidade creator_only: apenas o criador e usuários compartilhados podem ver documentos creator_only; matching de setor não concede acesso.",
      "Nota WhatsApp atualizada de 'brevemente' para 'Avisos por WhatsApp'.",
      "Aviso de expiração agora referencia tempo de antecedência configurado pela organização (30 dias por padrão).",
    ],
    fixes: [],
  },
  {
    version: "2.2.0",
    date: "2026-12-02",
    summary: "Ficheiros Excel no DocID e um gráfico de atividade mais fácil de ler.",
    features: [
      "Excel: pode anexar folhas de cálculo (.xlsx, .xls e .ods do LibreOffice). O painel do documento mostra as primeiras linhas e, ao clicar, abre a folha completa dentro da app, com as colunas, as linhas e os separadores das folhas, como no Excel.",
      "A pesquisa e o assistente também procuram no texto das folhas de cálculo, e o identificador escrito numa célula é reconhecido.",
      "As pastas vigiadas também detetam ficheiros Excel (.xlsx).",
      "Dashboard: a atividade dos últimos 14 dias aparece num gráfico de linhas. Ao passar o rato vê o dia com o número de identificadores e de documentos.",
    ],
    fixes: [],
  },
  {
    version: "2.1.0",
    date: "2026-12-02",
    summary: "Menos cliques no dia a dia, aprovações mais rápidas e uma conta mais segura.",
    features: [
      "Dashboard: abre com o seu trabalho. Os números que gerou e ainda não têm documento, os documentos a expirar nos próximos 30 dias, os pedidos à espera da sua decisão e os seus últimos números, com \"Copiar\" e \"Anexar\" à mão.",
      "Pesquisa global: carregue em Ctrl+K em qualquer ecrã para encontrar identificadores, documentos, pessoas e páginas, e abri-los só com o teclado.",
      "Identificadores: \"Anexar\" na própria linha, imprimir etiquetas autocolantes (folha A4 de 3×7) para os documentos em papel e exportar a lista para Excel (CSV).",
      "Aprovações: selecione vários pedidos e aprove-os ou rejeite-os de uma vez, encaminhe um pedido a outra pessoa quando estiver ausente e veja há quantos dias cada um espera. Os pedidos parados há 3 dias ou mais geram um lembrete diário.",
      "Validades: o administrador escolhe com quanta antecedência chega o primeiro aviso (de 30 a 180 dias), também por categoria. Às segundas-feiras chega um resumo por e-mail com o que expira em breve.",
      "Assistente: responde a perguntas de seguimento (\"e desses, quais expiram este ano?\"), entende períodos como \"este mês\" ou \"nos próximos 3 meses\" e resume um documento a partir do painel do documento.",
      "Verificação em dois passos (Perfil): além da palavra-passe, um código da aplicação de autenticação do telemóvel. Em Perfil → Sessões vê também os seus computadores e navegadores.",
      "Modelos por setor de atividade (Construção, Saúde, Ensino, Advocacia): categorias de documentos próprias do setor e departamentos sugeridos.",
      "Funções de acesso: cada função diz por extenso o que permite, por exemplo \"Documentos: consultar, criar e aprovar\".",
      "Segurança: pode trabalhar sem ligação durante 48 horas. Nas últimas 12 horas aparece um aviso e, ao fim delas, a sessão termina e é preciso entrar de novo. O que fez sem ligação fica guardado e é sincronizado depois de entrar.",
    ],
    fixes: [
      "As listas de identificadores, utilizadores e auditoria já não param nos primeiros registos: passam de página e a pesquisa procura em todos.",
      "A lista de documentos abre mais depressa em organizações com muitos documentos.",
      "Cores e textos revistos em todos os ecrãs, e confirmações mais claras antes de ações que não se desfazem.",
      "Depois de algum tempo sem ligação, já não é preciso voltar a entrar ao recuperar a ligação (até 48 horas).",
    ],
  },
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
      "Esta janela: depois de cada atualização mostra o que mudou, e pode voltar a abri-la em Novidades, no menu do seu nome.",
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
      "Documentos: nova tela com a lista de um lado e os detalhes do documento selecionado do outro, a ocupar o espaço livre do ecrã.",
      "Pré-visualização da primeira página do documento, como uma folha, à semelhança do Word Online.",
      "Perfis: uma vista por colaborador com todos os seus documentos, para os Recursos Humanos.",
    ],
    fixes: [
      "As pré-visualizações dos documentos passaram a funcionar dentro da aplicação.",
    ],
  },
];
