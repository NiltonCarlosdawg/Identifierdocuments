import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { readFileSync } from "fs";
import { ocrAssets } from "./ocr-assets";

// Versão da app (o scripts/bump-desktop-version.sh mantém-na igual à do tauri.conf.json):
// a janela "Novidades" compara-a com a última versão que a pessoa viu.
const APP_VERSION = JSON.parse(readFileSync(path.resolve(__dirname, "package.json"), "utf8")).version as string;

export default defineConfig({
  plugins: [react(), ocrAssets()],
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  base: '',
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
});
