/**
 * Página inicial pré-gerada no build (scripts/prerender.mjs): o HTML já traz todo o texto, para
 * o Google o ler à primeira, sem esperar pelo JavaScript.
 *
 * Nesse caso as secções aparecem logo, sem a animação de entrada (que começa invisível: no HTML
 * gerado o texto ficaria marcado como escondido). Avaliado antes do primeiro render, por isso o
 * servidor e o navegador desenham o mesmo e o React reaproveita o HTML (hydrateRoot).
 */
export const STATIC_RENDER: boolean =
  typeof window === "undefined" || !!document.getElementById("root")?.hasChildNodes();
