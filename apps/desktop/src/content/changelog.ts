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
