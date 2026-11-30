/**
 * Verificador de QR no telemóvel, sem rede (semana 6): gera dist/v-sw.js com a lista exacta dos
 * ficheiros da página /v/ (os nomes mudam em cada build), para o service worker os guardar.
 *
 * Fica na raiz (e não em /v/) para poder ter o âmbito "/v": o endereço impresso no QR é
 * docid.milvendas.ao/v#… (sem barra), que um âmbito "/v/" não apanhava sem rede.
 */
import { createHash } from "node:crypto";
import type { Plugin } from "vite";

export function verifyPwa(): Plugin {
  return {
    name: "docid-verify-pwa",
    apply: "build",
    generateBundle(_opts, bundle) {
      const entry = Object.values(bundle).find((c: any) => c.type === "chunk" && c.isEntry && /\/v\/index\.html$/.test(c.facadeModuleId ?? ""));
      if (!entry) return;
      const files = new Set<string>();
      const walk = (name: string) => {
        const c: any = bundle[name];
        if (!c || files.has(name)) return;
        files.add(name);
        for (const css of c.viteMetadata?.importedCss ?? []) files.add(css);
        for (const a of c.viteMetadata?.importedAssets ?? []) files.add(a);
        for (const i of [...(c.imports ?? []), ...(c.dynamicImports ?? [])]) walk(i);
      };
      walk(entry.fileName);
      const precache = ["/v/", "/v/manifest.webmanifest", "/icon.png", "/apple-touch-icon.png", ...[...files].sort().map((f) => `/${f}`)];
      const version = createHash("sha256").update(precache.join("\n")).digest("hex").slice(0, 12);
      const sw = `// Gerado no build (verify-pwa.ts). Página /v/ disponível sem rede.
const CACHE = "docid-v-${version}";
const PRECACHE = ${JSON.stringify(precache)};
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("docid-v-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  // A página (/v ou /v/): primeiro a rede, para receber actualizações; sem rede a cópia guardada.
  // Pede sempre /v/ (sem o redireccionamento /v → /v/ do servidor); o QR fica no # da janela.
  if (req.mode === "navigate" && (url.pathname === "/v" || url.pathname.startsWith("/v/"))) {
    e.respondWith(fetch("/v/", { credentials: "same-origin" }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put("/v/", copy)); }
      return res;
    }).catch(() => caches.match("/v/")));
    return;
  }
  // Ficheiros com nome único por versão: a cópia guardada serve sempre.
  if (PRECACHE.includes(url.pathname)) e.respondWith(caches.match(url.pathname).then((hit) => hit || fetch(req)));
});
`;
      this.emitFile({ type: "asset", fileName: "v-sw.js", source: sw });
    },
  };
}
