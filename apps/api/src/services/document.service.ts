import fs from "node:fs";
import path from "node:path";
import { isSpreadsheet, spreadsheetText } from "../lib/spreadsheet";

export interface VerificationResult {
  found: boolean;
  identifier: string;
  mimeType: string;
  method: string;
  excerpt?: string;
  /** Texto completo extraído ("" num digitalizado sem texto: o desktop faz o OCR). */
  text?: string;
}

const MAX_EXTRACT_BYTES = Number(process.env.MAX_FILE_SIZE) || 52_428_800; // 50MB

async function extractPdfText(filePath: string): Promise<string> {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_EXTRACT_BYTES) throw new Error("PDF demasiado grande para extracção de texto (máx. 50MB).");
  const pdfParse = (await import("pdf-parse")).default;
  const buffer = fs.readFileSync(filePath);
  const data = await pdfParse(buffer);
  return data.text;
}

async function extractDocxText(filePath: string): Promise<string> {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_EXTRACT_BYTES) throw new Error("DOCX demasiado grande para extracção de texto (máx. 50MB).");
  const mammoth = await import("mammoth");
  const result = await mammoth.extractRawText({ path: filePath });
  return result.value;
}

function extractSpreadsheetText(filePath: string): string {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_EXTRACT_BYTES) throw new Error("Folha de cálculo demasiado grande para extracção de texto (máx. 50MB).");
  return spreadsheetText(fs.readFileSync(filePath));
}

function extractPlainText(filePath: string): string {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_EXTRACT_BYTES) throw new Error("Ficheiro de texto demasiado grande para leitura (máx. 50MB).");
  return fs.readFileSync(filePath, "utf-8");
}

/** Imagens (digitalizações) e PDF: os únicos ficheiros em que o OCR do desktop pode ler texto. */
export function isOcrCandidate(mimeType: string, filename: string): boolean {
  return mimeType === "application/pdf" || mimeType.startsWith("image/") || /\.(pdf|png|jpe?g|tiff?|bmp|webp)$/i.test(filename);
}

/** Texto do ficheiro, sem procurar o identificador. Imagens: "" (sem OCR no servidor). */
export async function extractDocumentText(filePath: string, mimeType: string): Promise<{ text: string; method: string }> {
  const ext = path.extname(filePath).toLowerCase();
  if (mimeType === "application/pdf" || ext === ".pdf") return { text: await extractPdfText(filePath), method: "pdf-parse" };
  if (mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || ext === ".docx") {
    return { text: await extractDocxText(filePath), method: "mammoth" };
  }
  if (isSpreadsheet(mimeType, filePath)) return { text: extractSpreadsheetText(filePath), method: "sheetjs" };
  if (["text/plain", "text/markdown", "text/csv"].includes(mimeType) || [".txt", ".md", ".csv"].includes(ext)) {
    return { text: extractPlainText(filePath), method: "plain-text" };
  }
  if (mimeType.startsWith("image/") || [".jpg", ".jpeg", ".png"].includes(ext)) return { text: "", method: "image" };
  throw new Error(`Tipo de ficheiro não suportado: ${mimeType || ext}`);
}

/** Excerto à volta do identificador (o que a API guarda em extracted_text), ou undefined. */
export function identifierExcerpt(text: string, identifier: string): string | undefined {
  const idx = findIdentifierIndex(text, identifier);
  if (idx < 0) return undefined;
  return text.slice(Math.max(0, idx - 40), Math.min(text.length, idx + identifier.length + 40)).replace(/\n+/g, " ").trim();
}

export async function verifyDocumentContainsIdentifier(
  filePath: string,
  mimeType: string,
  identifier: string
): Promise<VerificationResult> {
  let text = "";
  let method = "";
  const ext = path.extname(filePath).toLowerCase();

  try {
    const isPhysical = mimeType.startsWith("image/") || ext === ".jpg" || ext === ".jpeg" || ext === ".png";
    
    if (mimeType === "application/pdf" || ext === ".pdf") {
      text = await extractPdfText(filePath);
      method = "pdf-parse";
    } else if (
      mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      ext === ".docx"
    ) {
      text = await extractDocxText(filePath);
      method = "mammoth";
    } else if (isSpreadsheet(mimeType, filePath)) {
      text = extractSpreadsheetText(filePath);
      method = "sheetjs";
    } else if (mimeType === "application/msword" || ext === ".doc") {
      throw new Error(".doc (formato binário antigo do Word) ainda não é suportado para verificação automática. Converta para .docx ou .pdf antes de anexar.");
    } else if (["text/plain", "text/markdown", "text/csv"].includes(mimeType) || [".txt", ".md", ".csv"].includes(ext)) {
      text = extractPlainText(filePath);
      method = "plain-text";
    } else if (isPhysical) {
      // CORREÇÃO (Fix 5): Scans físicos (imagens) ainda não têm OCR. 
      // Permitimos o anexo marcando como verificação manual pendente.
      return { found: true, identifier, mimeType, method: "manual-verify-required", excerpt: "[Imagem: Verificação manual necessária]", text: "" };
    } else {
      throw new Error(`Tipo de ficheiro não suportado: ${mimeType || ext}. Formatos aceites: PDF, DOCX, XLSX, XLS, ODS, TXT, MD, CSV.`);
    }
  } catch (err: any) {
    throw new Error(`Falha ao extrair texto do documento: ${err.message}`);
  }

  // Ocorrência isolada: "VL-PROP-2026-0101-100" não pode bater dentro de "…-1000"
  // nem de "XVL-PROP-…" (outra organização com prefixo que termina igual).
  const idx = findIdentifierIndex(text, identifier);
  const found = idx >= 0;

  let excerpt: string | undefined;
  if (found) {
    const start = Math.max(0, idx - 40);
    const end = Math.min(text.length, idx + identifier.length + 40);
    excerpt = text.slice(start, end).replace(/\n+/g, " ").trim();
  }

  return { found, identifier, mimeType, method, excerpt, text };
}

/** Posição da primeira ocorrência isolada do identificador no texto, ou -1. */
export function findIdentifierIndex(text: string, identifier: string): number {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?<![A-Z0-9])${escaped}(?![0-9])`).exec(text);
  return match ? match.index : -1;
}
