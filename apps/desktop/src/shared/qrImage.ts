/**
 * Ler um QR de uma imagem ou da primeira página de um PDF (verificação no desktop).
 * Imagens: o navegador descodifica; PDF: pdf.js desenha a página 1 em alta resolução.
 */
import jsQR from "jsqr";

function scan(canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" })?.data ?? null;
}

async function fromImage(blob: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  // Imagens enormes (fotografias) ficam lentas: até 2000 px de lado chega para um QR.
  const k = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.round(bitmap.width * k); canvas.height = Math.round(bitmap.height * k);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return scan(canvas);
}

async function fromPdf(bytes: ArrayBuffer): Promise<string | null> {
  const pdfjs = await import("pdfjs-dist");
  const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    const page = await doc.getPage(1);
    for (const scale of [3, 5]) { // um QR pequeno no canto precisa de mais resolução
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise;
      const found = scan(canvas);
      if (found) return found;
    }
    return null;
  } finally {
    await doc.destroy();
  }
}

export async function readQrFromFile(file: File): Promise<string | null> {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  return isPdf ? fromPdf(await file.arrayBuffer()) : fromImage(file);
}
