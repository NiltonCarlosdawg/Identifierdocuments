/**
 * Carimbo opcional do QR de autenticidade num PDF, no canto inferior direito da primeira página
 * (decisão 4 do desenho técnico: escolhido ao anexar). O ficheiro registado (e o SHA-256 que a
 * página de verificação compara) é o PDF já carimbado.
 */
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import QRCode from "qrcode";

const CM = 72 / 2.54;

export async function stampQr(pdf: ArrayBuffer | Uint8Array, qrUrl: string, identifier: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf);
  const page = doc.getPage(0);
  const png = await doc.embedPng(await QRCode.toDataURL(qrUrl, { errorCorrectionLevel: "M", margin: 1, width: 480 }));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const size = 2.5 * CM, margin = 0.8 * CM, label = 0.55 * CM;
  const { width } = page.getSize();
  const x = width - margin - size, y = margin + label;
  // Fundo branco: o QR lê-se mesmo sobre uma imagem ou um fundo de cor.
  page.drawRectangle({ x: x - 3, y: margin - 2, width: size + 6, height: size + label + 5, color: rgb(1, 1, 1) });
  page.drawImage(png, { x, y, width: size, height: size });
  const fit = (text: string, max: number) => { let s = max; while (s > 3 && font.widthOfTextAtSize(text, s) > size) s -= 0.25; return s; };
  const idSize = fit(identifier, 6.5);
  page.drawText(identifier, { x: x + (size - font.widthOfTextAtSize(identifier, idSize)) / 2, y: margin + 6, size: idSize, font, color: rgb(0.1, 0.1, 0.1) });
  const hint = "Verificar em docid.milvendas.ao/v";
  const hintSize = fit(hint, 5);
  page.drawText(hint, { x: x + (size - font.widthOfTextAtSize(hint, hintSize)) / 2, y: margin, size: hintSize, font, color: rgb(0.35, 0.35, 0.35) });
  return doc.save();
}
