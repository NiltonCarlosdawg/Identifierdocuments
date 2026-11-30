/**
 * Lê por OCR, em segundo plano, os documentos digitalizados da organização que ainda não têm
 * texto (os enviados por este computador, os que vieram da fila sem rede e os antigos), para
 * entrarem na pesquisa. A API reserva cada documento para um só computador (POST /documents/ocr/claim).
 *
 * Um documento de cada vez, só com rede, e pára ao sair da sessão. Pode ser desligado em
 * Configurações (docid.ocr.enabled = "0").
 */
import { api } from "../di/container";
import { ocrFile } from "../../shared/ocr";

interface OcrJob { documentId: string; versionId: string; identifier: string | null; filename: string; mimeType: string; fileSize: number; version: number }

const EVERY_MS = 5 * 60_000;
/** Ficheiros maiores ficam para o OCR manual (não vale a pena descarregar 50 MB em segundo plano). */
const MAX_BYTES = 25 * 1024 * 1024;
const ENABLED_KEY = "docid.ocr.enabled";

export const isOcrEnabled = () => localStorage.getItem(ENABLED_KEY) !== "0";
export const setOcrEnabled = (on: boolean) => localStorage.setItem(ENABLED_KEY, on ? "1" : "0");

type Listener = (s: { running: boolean; done: number; current: string | null }) => void;
const listeners = new Set<Listener>();
let state = { running: false, done: 0, current: null as string | null };
const emit = (patch: Partial<typeof state>) => { state = { ...state, ...patch }; listeners.forEach((l) => l(state)); };
export const onOcrProgress = (l: Listener) => { listeners.add(l); l(state); return () => { listeners.delete(l); }; };

let timer: ReturnType<typeof setInterval> | null = null;
let stopped = true;
let pass: Promise<void> | null = null;

async function runOnce(): Promise<void> {
  if (stopped || !isOcrEnabled() || !navigator.onLine) return;
  emit({ running: true });
  try {
    for (let round = 0; round < 20 && !stopped; round++) {
      const jobs = (await api.post<{ data: OcrJob[] }>("/documents/ocr/claim", { limit: 3 })).data;
      if (!jobs.length) break;
      for (const job of jobs) {
        if (stopped) return;
        emit({ current: job.identifier ?? job.filename });
        let text = "";
        if (job.fileSize <= MAX_BYTES) {
          try {
            const blob = await api.getBlob(`/documents/${job.documentId}/versions/${job.version}/download`);
            if (!blob) continue; // sem acesso ou ficheiro em falta: a reserva expira
            text = await ocrFile(blob, job.filename);
          } catch (err) {
            // Ficheiro estragado ou sem rede a meio: a reserva expira e outro computador tenta.
            console.warn("[OCR]", job.filename, err);
            continue;
          }
        }
        await api.put(`/documents/ocr/${job.versionId}`, { text }).catch(() => {});
        emit({ done: state.done + 1 });
      }
    }
  } catch {
    /* sem rede, licença só de consulta, sessão terminada: tenta na próxima volta */
  } finally {
    emit({ running: false, current: null });
  }
}

/** Corre já uma volta (por exemplo, logo depois de enviar um digitalizado). */
export function kickOcr(): Promise<void> {
  if (stopped) return Promise.resolve();
  if (!pass) pass = runOnce().finally(() => { pass = null; });
  return pass;
}

export function startOcrSweeper(): () => void {
  stopped = false;
  // Espera um pouco depois do arranque: primeiro a app, depois o OCR.
  const first = setTimeout(() => void kickOcr(), 20_000);
  timer = setInterval(() => void kickOcr(), EVERY_MS);
  const online = () => void kickOcr();
  window.addEventListener("online", online);
  return () => {
    stopped = true;
    clearTimeout(first);
    if (timer) clearInterval(timer);
    timer = null;
    window.removeEventListener("online", online);
  };
}
