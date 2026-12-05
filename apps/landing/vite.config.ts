import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { verifyPwa } from "./verify-pwa";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { FAQ } from "./src/content/faq";

// O <lastmod> da home passa a ser a data do build em vez de uma data fixa no repositório.
// Só corre no build do cliente (o --ssr escreve em dist-ssr/); se o sitemap ainda não existir, não faz nada.
const sitemapLastmod = {
  name: "sitemap-lastmod",
  closeBundle() {
    const file = fileURLToPath(new URL("./dist/sitemap.xml", import.meta.url));
    if (!existsSync(file)) return;
    const xml = readFileSync(file, "utf8");
    const lastmod = new Date().toISOString().slice(0, 10);
    writeFileSync(file, xml.replace(/<lastmod>[^<]*<\/lastmod>/, `<lastmod>${lastmod}</lastmod>`));
  },
};

// Gera o JSON-LD FAQPage do index.html a partir das mesmas perguntas que a página mostra.
const faqJsonLd = {
  name: "faq-jsonld",
  transformIndexHtml(html: string, ctx: { path: string }) {
    if (ctx.path !== "/index.html") return html; // só a página principal tem as perguntas frequentes
    const faq = {
      "@type": "FAQPage",
      "@id": "https://docid.milvendas.ao/#faq",
      mainEntity: FAQ.map(({ q, a }) => ({
        "@type": "Question",
        name: q,
        acceptedAnswer: { "@type": "Answer", text: a },
      })),
    };
    if (!html.includes('"__FAQ_JSONLD__"')) throw new Error("index.html sem o marcador __FAQ_JSONLD__");
    return html.replace('"__FAQ_JSONLD__"', JSON.stringify(faq, null, 2).replace(/\n/g, "\n          "));
  },
};

export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react(), faqJsonLd, sitemapLastmod, verifyPwa()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  build: {
    outDir: "dist",
    assetsInlineLimit: 2048,
    // /v: página de verificação dos QR de autenticidade (docid.milvendas.ao/v#DID1:…).
    // No build SSR (pré-geração da página inicial) a entrada é só src/entry-server.tsx.
    ...(isSsrBuild ? {} : { rollupOptions: { input: { main: "index.html", verify: "v/index.html", status: "estado/index.html" } } }),
  },
}));
