import { useEffect, useRef, useState } from "react";

/**
 * Ler o QR com a câmara, na própria página (semana 6). Usa o BarcodeDetector do navegador quando
 * existe (Android/Chrome) e o jsQR nos outros (iPhone/Safari). Nada sai do aparelho.
 */
export default function Scanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (stopped) return;
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const Detector = (window as any).BarcodeDetector;
        const detector = Detector ? new Detector({ formats: ["qr_code"] }) : null;
        const jsQR = detector ? null : (await import("jsqr")).default;
        const canvas = document.createElement("canvas");
        const tick = async () => {
          if (stopped) return;
          let text: string | null = null;
          try {
            if (detector) {
              text = (await detector.detect(v))[0]?.rawValue ?? null;
            } else if (v.videoWidth) {
              const k = Math.min(1, 800 / Math.max(v.videoWidth, v.videoHeight));
              canvas.width = Math.round(v.videoWidth * k); canvas.height = Math.round(v.videoHeight * k);
              const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
              ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              text = jsQR!(img.data, img.width, img.height)?.data ?? null;
            }
          } catch { /* um fotograma estragado: tenta o seguinte */ }
          if (text) { stopped = true; onResult(text); return; }
          timer = setTimeout(tick, 200);
        };
        void tick();
      } catch (e: any) {
        setError(e?.name === "NotAllowedError"
          ? "Sem autorização para usar a câmara. Autorize nas definições do navegador, ou leia o QR com a app da câmara."
          : "Não foi possível abrir a câmara neste aparelho. Leia o QR com a app da câmara.");
      }
    })();
    return () => { stopped = true; if (timer) clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [onResult]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/90 p-4" role="dialog" aria-label="Ler QR com a câmara" data-testid="scanner">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center">
        {error ? <p className="rounded-xl bg-white p-4 text-sm text-docid-error" role="alert">{error}</p> : (
          <div className="relative overflow-hidden rounded-2xl">
            <video ref={video} playsInline muted className="w-full" />
            <div className="pointer-events-none absolute inset-8 rounded-xl border-4 border-white/80" />
          </div>
        )}
        <p className="mt-4 text-center text-sm text-white">Aponte para o QR do documento.</p>
        <button onClick={onClose} className="mx-auto mt-4 rounded-lg bg-white px-5 py-2 text-sm font-semibold text-docid-text">Fechar</button>
      </div>
    </div>
  );
}
