// Gera o HTML da página inicial (dist/index.html) a partir do App React, para o Google ler o
// texto todo sem executar JavaScript. Corre depois de "vite build" e "vite build --ssr".
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { render } = await import(join(root, "dist-ssr", "entry-server.js"));
const file = join(root, "dist", "index.html");
const html = readFileSync(file, "utf8");
const marker = '<div id="root"></div>';
if (!html.includes(marker)) throw new Error("dist/index.html sem <div id=\"root\"></div>");
const body = render();
if (body.length < 5000) throw new Error(`HTML gerado demasiado curto (${body.length} caracteres)`);
writeFileSync(file, html.replace(marker, `<div id="root">${body}</div>`));
rmSync(join(root, "dist-ssr"), { recursive: true, force: true });
console.log(`página inicial pré-gerada: ${body.length} caracteres de HTML`);
