/**
 * PDF de texto simples, sem dependências: usado pelo certificado de conclusão de assinaturas.
 * Uma página A4 por cada 55 linhas, fonte Helvetica (base 14, todos os leitores têm). O texto
 * fica por comprimir para continuar a ser encontrado por ferramentas de pesquisa.
 */

const WIDTH = 595.28;
const HEIGHT = 841.89;
const MARGIN_X = 56;
const TOP = HEIGHT - 64;
const LINE_HEIGHT = 15;
const MAX_LINES = 46;

/** Os leitores de PDF não entendem UTF-8 sem uma fonte embutida: retira os acentos. */
function ascii(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7E]/g, "?");
}

function escapeText(text: string): string {
  return ascii(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** Corta por palavras para não passar do limite de caracteres de uma linha. */
export function wrapLine(text: string, max = 86): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = "";
  for (const word of words) {
    if (!line) { line = word; continue; }
    if (`${line} ${word}`.length <= max) line += ` ${word}`;
    else { out.push(line); line = word; }
  }
  if (line) out.push(line);
  return out.length ? out : [""];
}

export interface PdfDocument {
  title: string;
  subtitle?: string;
  lines: string[];
}

export function textPdf(doc: PdfDocument): Uint8Array {
  const paragraphs: string[] = [];
  if (doc.subtitle) paragraphs.push(...wrapLine(doc.subtitle), "");
  for (const line of doc.lines) paragraphs.push(...wrapLine(line));

  const pages: string[][] = [];
  for (let i = 0; i < paragraphs.length || pages.length === 0; i += MAX_LINES) {
    pages.push(paragraphs.slice(i, i + MAX_LINES));
  }

  const objects: string[] = [];
  const add = (body: string) => { objects.push(body); return objects.length; };

  const catalogId = add("<< /Type /Catalog /Pages 2 0 R >>");
  const pagesId = add(""); // preenchido depois de saber os ids das páginas
  const regularFont = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const boldFont = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");

  const pageIds: number[] = [];
  for (const lines of pages) {
    let content = `BT\n/F2 15 Tf\n${MARGIN_X} ${TOP} Td\n(${escapeText(doc.title)}) Tj\n/F1 10 Tf\n0 -24 Td\n`;
    let y = TOP - 24;
    for (const line of lines) {
      content += `(${escapeText(line)}) Tj\n0 -${LINE_HEIGHT} Td\n`;
      y -= LINE_HEIGHT;
    }
    content += "ET\n";
    content += `BT /F1 8 Tf ${MARGIN_X} 32 Td (${escapeText("DocID - certificado de assinatura electrónica")}) Tj ET\n`;
    const stream = `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}endstream`;
    const contentId = add(stream);
    pageIds.push(add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${WIDTH.toFixed(2)} ${HEIGHT.toFixed(2)}] ` +
      `/Resources << /Font << /F1 ${regularFont} 0 R /F2 ${boldFont} 0 R >> >> /Contents ${contentId} 0 R >>`,
    ));
  }

  objects[pagesId - 1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`;

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, "latin1"));
}
