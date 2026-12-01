/**
 * Versão web (app.docid.milvendas.ao, `bun run build:web`): a mesma interface, só online.
 * O que depende do computador (scanner, impressora, pastas vigiadas, fila offline, atualizações
 * da app, endereço do servidor) não aparece. Decidido por build e não pelo Tauri em execução,
 * para a build de browser dos testes e2e continuar igual à do desktop.
 */
export const IS_WEB = import.meta.env.VITE_PLATFORM === "web";
