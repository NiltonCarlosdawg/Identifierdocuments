/**
 * Importação automática das pastas vigiadas: para programas que não têm API e só gravam os PDFs
 * dos documentos numa pasta (Primavera e outros ERP). Cada pasta pode ter uma regra: a categoria
 * em que os documentos ficam e o nome do programa. O nome do ficheiro (sem extensão) é a
 * referência do documento nesse programa: o mesmo ficheiro gravado outra vez não duplica.
 *
 * As regras ficam neste computador (como as próprias pastas vigiadas).
 */
export interface FolderImportRule {
  categoryId: string;
  /** Nome do programa de origem, ex.: "Primavera". */
  system: string;
}

const KEY = "docid.folderImport.v1";

export function loadRules(): Record<string, FolderImportRule> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

export function saveRule(folder: string, rule: FolderImportRule | null): Record<string, FolderImportRule> {
  const rules = loadRules();
  if (rule) rules[folder] = rule; else delete rules[folder];
  localStorage.setItem(KEY, JSON.stringify(rules));
  window.dispatchEvent(new Event("docid:folder-import-rules"));
  return rules;
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** A regra da pasta mais próxima que contém o ficheiro (também em subpastas). */
export function ruleFor(path: string, rules: Record<string, FolderImportRule>): FolderImportRule | null {
  const file = norm(path);
  const isWin = /^[a-z]:\//i.test(file);
  let best: { len: number; rule: FolderImportRule } | null = null;
  for (const [folder, rule] of Object.entries(rules)) {
    const f = norm(folder);
    const inside = isWin ? file.toLowerCase().startsWith(f.toLowerCase() + "/") : file.startsWith(f + "/");
    if (inside && (!best || f.length > best.len)) best = { len: f.length, rule };
  }
  return best?.rule ?? null;
}

/** Só o que o computador consegue ler e confirmar (PDF e imagens digitalizadas). */
export function importable(path: string): boolean {
  return /\.(pdf|png|jpe?g)$/i.test(path);
}

/** "C:\\Primavera\\PDF\\FA 2026_0042.pdf" → "FA 2026_0042". */
export function referenceFromPath(path: string): string {
  const name = norm(path).split("/").pop() || path;
  return name.replace(/\.[^.]+$/, "").trim().slice(0, 120);
}

export function fileNameFromPath(path: string): string {
  return norm(path).split("/").pop() || "documento";
}

export function mimeFor(path: string): string {
  if (/\.pdf$/i.test(path)) return "application/pdf";
  if (/\.png$/i.test(path)) return "image/png";
  return "image/jpeg";
}
