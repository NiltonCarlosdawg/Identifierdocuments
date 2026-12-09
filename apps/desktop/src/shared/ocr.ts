/**
 * OCR em português, no computador e sem rede (Tesseract em WebAssembly, ficheiros em /ocr/ —
 * ver ocr-assets.ts). Lê imagens (digitalizações, fotografias) e PDF só com imagens, desenhando
 * cada página com o pdf.js.
 *
 * Um único worker para a app inteira (o modelo ocupa ~100 MB de memória), desligado ao fim de um
 * minuto sem uso.
 */
import type { Worker } from "tesseract.js";

const IDLE_MS = 60_000;
/** Páginas lidas num PDF: um contrato longo digitalizado não pode prender o computador. */
export const OCR_MAX_PAGES = 15;
/** ~220 ppp: o Tesseract lê melhor texto com 20–30 px de altura. */
const PDF_SCALE = 3;

let workerP: Promise<Worker> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let busy = 0;

function base(): string {
  return new URL("/ocr/", window.location.origin).href;
}

/** Módulo WebAssembly mínimo com uma instrução SIMD (o mesmo teste do wasm-feature-detect). */
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

/** O motor a carregar: com SIMD (todos os computadores atuais) ou sem. Só estes dois vêm na app. */
export function coreFile(): string {
  let simd = false;
  try { simd = WebAssembly.validate(SIMD_PROBE); } catch { /* sem WebAssembly: o worker falha e o OCR fica desligado */ }
  return `${base()}${simd ? "tesseract-core-simd-lstm.wasm.js" : "tesseract-core-lstm.wasm.js"}`;
}

async function getWorker(): Promise<Worker> {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (!workerP) {
    workerP = (async () => {
      const { createWorker, OEM } = await import("tesseract.js");
      return createWorker("por", OEM.LSTM_ONLY, {
        workerPath: `${base()}worker.min.js`,
        corePath: coreFile(),
        langPath: base(),
        workerBlobURL: false, // a CSP só deixa correr scripts da própria app
        gzip: true,
        cacheMethod: "none", // o modelo já está no disco, dentro da app
      });
    })();
    workerP.catch(() => { workerP = null; });
  }
  return workerP;
}

function scheduleIdle() {
  if (busy > 0) return;
  idleTimer = setTimeout(async () => {
    const w = workerP;
    workerP = null;
    if (w) (await w.catch(() => null))?.terminate();
  }, IDLE_MS);
}

async function withWorker<T>(fn: (w: Worker) => Promise<T>): Promise<T> {
  busy++;
  try { return await fn(await getWorker()); } finally { busy--; scheduleIdle(); }
}

/** Menos de 30 caracteres visíveis: o ficheiro não tem texto (digitalizado) e vale a pena o OCR. */
export function needsOcr(text: string | null | undefined): boolean {
  return !text || text.replace(/\s+/g, "").length < 30;
}

export function isOcrFile(name: string, mimeType = ""): boolean {
  return mimeType === "application/pdf" || mimeType.startsWith("image/") || /\.(pdf|png|jpe?g|bmp|webp|gif)$/i.test(name);
}

export interface OcrProgress { page: number; pages: number }

async function recognizeCanvas(w: Worker, canvas: HTMLCanvasElement | ImageBitmap | Blob): Promise<string> {
  const { data } = await w.recognize(canvas as any);
  return data.text.trim();
}

/** Texto de um PDF: o que já tiver nas páginas com texto, e OCR nas páginas só com imagem. */
export async function ocrPdf(bytes: ArrayBuffer | Uint8Array, onProgress?: (p: OcrProgress) => void): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    const pages = Math.min(doc.numPages, OCR_MAX_PAGES);
    const out: string[] = [];
    await withWorker(async (w) => {
      for (let n = 1; n <= pages; n++) {
        onProgress?.({ page: n, pages });
        const page = await doc.getPage(n);
        const own = (await page.getTextContent()).items.map((i: any) => i.str ?? "").join(" ");
        if (!needsOcr(own)) { out.push(own.trim()); continue; }
        const viewport = page.getViewport({ scale: PDF_SCALE });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
        await page.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise;
        out.push(await recognizeCanvas(w, canvas));
        canvas.width = canvas.height = 0; // liberta a memória da página já
      }
    });
    // "\f" separa as páginas: o assistente usa-o para citar a página. Não filtrar vazias, para
    // a numeração não andar.
    return out.join("\f");
  } finally {
    await doc.destroy();
  }
}

/** Texto de uma imagem (PNG, JPEG…). */
export async function ocrImage(blob: Blob): Promise<string> {
  return withWorker((w) => recognizeCanvas(w, blob));
}

/*
 * Texto já lido nesta sessão, por SHA-256 do ficheiro: o OCR feito ao escolher o ficheiro (para a
 * sugestão de categoria) é o mesmo que o envio em segundo plano devolve à API, sem ler duas vezes.
 */
const recent = new Map<string, string>();
const shaOf = async (b: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");

/** OCR de um ficheiro qualquer (PDF ou imagem); "" se não for nenhum dos dois. */
export async function ocrFile(data: Blob, name: string, onProgress?: (p: OcrProgress) => void): Promise<string> {
  const isPdf = data.type === "application/pdf" || /\.pdf$/i.test(name);
  if (!isPdf && !isOcrFile(name, data.type)) return "";
  const bytes = await data.arrayBuffer();
  const sha = await shaOf(bytes);
  const known = recent.get(sha);
  if (known !== undefined) return known;
  let text: string;
  if (isPdf) text = await ocrPdf(bytes, onProgress);
  else { onProgress?.({ page: 1, pages: 1 }); text = await ocrImage(new Blob([bytes], { type: data.type })); }
  recent.set(sha, text);
  if (recent.size > 20) recent.delete(recent.keys().next().value!);
  return text;
}
