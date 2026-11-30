import { useEffect, useState } from "react";
import { ScanText } from "lucide-react";
import { isOcrEnabled, kickOcr, onOcrProgress, setOcrEnabled } from "../../infrastructure/ocr/ocrSweeper";

/** Configurações → Pastas Vigiadas: OCR dos digitalizados neste computador. */
export default function OcrSettings() {
  const [enabled, setEnabled] = useState(isOcrEnabled);
  const [s, setS] = useState({ running: false, done: 0, current: null as string | null });
  useEffect(() => onOcrProgress(setS), []);

  const toggle = (on: boolean) => {
    setOcrEnabled(on); setEnabled(on);
    if (on) void kickOcr();
  };
  return (
    <div className="docid-panel space-y-2 p-5" data-testid="ocr-settings">
      <label className="flex items-start gap-3">
        <input type="checkbox" checked={enabled} onChange={e => toggle(e.target.checked)} className="mt-1" data-testid="ocr-enabled" />
        <span>
          <span className="flex items-center gap-2 text-sm font-semibold text-docid-text"><ScanText className="h-4 w-4" /> Ler o texto dos documentos digitalizados (OCR)</span>
          <span className="block text-xs text-docid-muted">
            Este computador lê, em português e sem enviar os ficheiros para fora, o texto dos PDF digitalizados e das imagens
            que ainda não o têm, para os encontrar na pesquisa. Trabalha em segundo plano, um documento de cada vez.
          </span>
        </span>
      </label>
      {enabled && (
        <p className="text-xs text-docid-muted" role="status">
          {s.running ? `A ler${s.current ? ` ${s.current}` : ""}…` : "À espera de documentos novos."}
          {s.done > 0 && ` ${s.done} lido${s.done === 1 ? "" : "s"} nesta sessão.`}
        </p>
      )}
    </div>
  );
}
