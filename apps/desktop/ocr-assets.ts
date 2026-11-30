/**
 * OCR sem rede: o Tesseract (tesseract.js) precisa do worker, do motor em WebAssembly e do modelo
 * de português. Este plugin serve-os em /ocr/ no `vite dev` e copia-os para dist/ocr/ no build,
 * para a app nunca os ir buscar à internet (o tesseract.js usa uma CDN por omissão).
 *
 * Só as variantes "lstm" do motor (o modelo best_int, 1,4 MB, só tem a rede neuronal), com e sem
 * SIMD; a "relaxed SIMD" fica de fora (mais 3,9 MB no instalador para quase nada): src/shared/ocr.ts
 * escolhe o ficheiro.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

const require = createRequire(import.meta.url);
const tesseractDir = path.dirname(require.resolve("tesseract.js/package.json"));
const coreDir = path.dirname(createRequire(path.join(tesseractDir, "package.json")).resolve("tesseract.js-core/package.json"));
const porDir = path.dirname(require.resolve("@tesseract.js-data/por/package.json"));

export const OCR_FILES: Record<string, string> = {
  "worker.min.js": path.join(tesseractDir, "dist/worker.min.js"),
  "tesseract-core-lstm.wasm.js": path.join(coreDir, "tesseract-core-lstm.wasm.js"),
  "tesseract-core-simd-lstm.wasm.js": path.join(coreDir, "tesseract-core-simd-lstm.wasm.js"),
  "por.traineddata.gz": path.join(porDir, "4.0.0_best_int/por.traineddata.gz"),
};

export function ocrAssets(): Plugin {
  return {
    name: "docid-ocr-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = req.url?.match(/^\/ocr\/([^?#]+)/);
        const file = m && OCR_FILES[m[1]];
        if (!file) return next();
        res.setHeader("Content-Type", file.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [name, file] of Object.entries(OCR_FILES)) {
        this.emitFile({ type: "asset", fileName: `ocr/${name}`, source: readFileSync(file) });
      }
    },
  };
}
