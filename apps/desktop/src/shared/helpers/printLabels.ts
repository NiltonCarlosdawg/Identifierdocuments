export interface LabelData { identifier: string; category?: string | null; issuedTo?: string | null; date?: string | null }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

/** HTML da folha de etiquetas: A4 com 3×7 (63,5 × 38,1 mm, o formato das folhas autocolantes L7160). */
export function labelsHtml(labels: LabelData[]): string {
  const cells = labels.map(l => `<div class="label"><div class="id">${esc(l.identifier)}</div>`
    + (l.category ? `<div class="cat">${esc(l.category)}</div>` : "")
    + (l.issuedTo ? `<div class="to">${esc(l.issuedTo)}</div>` : "")
    + (l.date ? `<div class="date">${esc(l.date)}</div>` : "") + `</div>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Etiquetas DocID</title><style>
    @page { size: A4; margin: 15.1mm 7.2mm; }
    body { margin: 0; font-family: Arial, sans-serif; }
    .sheet { display: grid; grid-template-columns: repeat(3, 63.5mm); grid-auto-rows: 38.1mm; column-gap: 2.5mm; }
    .label { box-sizing: border-box; padding: 3mm 4mm; overflow: hidden; display: flex; flex-direction: column; justify-content: center; break-inside: avoid; }
    .id { font: 700 10.5pt ui-monospace, Consolas, "Courier New", monospace; word-break: break-all; }
    .cat { font-size: 8pt; margin-top: 1.5mm; }
    .to { font-size: 8pt; color: #333; margin-top: 0.5mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .date { font-size: 7pt; color: #555; margin-top: 0.5mm; }
  </style></head><body><div class="sheet">${cells}</div></body></html>`;
}

/** Imprime as etiquetas (iframe escondido, como a etiqueta do QR: funciona no Tauri e no navegador). */
export function printLabels(labels: LabelData[]) {
  const frame = document.createElement("iframe");
  frame.style.position = "fixed"; frame.style.width = "0"; frame.style.height = "0"; frame.style.border = "0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open(); doc.write(labelsHtml(labels)); doc.close();
  frame.contentWindow!.focus();
  setTimeout(() => { frame.contentWindow!.print(); setTimeout(() => frame.remove(), 1000); }, 100);
}
