import { useEffect } from "react";
import { api, watcher } from "../../infrastructure/di/container";
import { isNetworkError } from "../../shared/errors/mapError";
import { plural } from "../../shared/helpers/plural";
import { isTauriRuntime, notifyNative } from "../../shared/helpers/notifications";
import { fileNameFromPath, importable, loadRules, mimeFor, referenceFromPath, ruleFor } from "../../shared/folderImport";
import { useAppConfigStore } from "../stores/configStore";
import { useWatcherStore } from "../stores/watcherStore";
import { planHas, usePlanStore } from "../stores/planStore";

/** Segundos desde a última alteração antes de importar: o programa pode ainda estar a gravar o PDF. */
const SETTLE_SECONDS = 5;
const MAX_FAILURES = 3;

/**
 * Importação automática das pastas vigiadas (Primavera e outros programas sem API): cada PDF novo
 * numa pasta com regra é arquivado sozinho (POST /integrations/import) e fica "Adicionado".
 * Corre quando a pasta avisa, de minuto a minuto e quando volta a ligação. Sem ligação, os
 * ficheiros esperam na lista de detetados e seguem depois. Montado no Layout autenticado.
 */
export default function FolderImportBridge() {
  useEffect(() => {
    if (!isTauriRuntime() || !watcher.isAvailable()) return;
    let cancelled = false;
    let running = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const failures = new Map<string, number>();

    const sweep = async () => {
      if (running) { again = true; return; }
      running = true;
      let imported = 0;
      try {
        const rules = loadRules();
        if (Object.keys(rules).length === 0) return;
        // Fora do plano: os ficheiros ficam na lista de detetados, como numa pasta sem regra.
        if (!planHas(usePlanStore.getState().features, "integrations")) return;
        const files = await watcher.getFiles("detected");
        const { invoke } = await import("@tauri-apps/api/core");
        for (const f of files) {
          if (cancelled) return;
          const rule = ruleFor(f.path, rules);
          if (!rule || !importable(f.path) || (failures.get(f.path) ?? 0) >= MAX_FAILURES) continue;
          if (Date.now() / 1000 - f.mtime < SETTLE_SECONDS) { schedule(SETTLE_SECONDS * 1000); continue; }
          try {
            const bytes = await invoke<ArrayBuffer>("read_local_document", { path: f.path });
            const fd = new FormData();
            fd.append("file", new File([bytes], fileNameFromPath(f.path), { type: mimeFor(f.path) }));
            fd.append("categoryId", rule.categoryId);
            fd.append("externalSystem", rule.system || "pasta");
            fd.append("externalRef", referenceFromPath(f.path));
            fd.append("description", `Importado automaticamente de ${rule.system || "uma pasta vigiada"}.`);
            await api.post("/integrations/import", fd);
            await watcher.setFileStatus(f.path, "added");
            failures.delete(f.path);
            imported++;
          } catch (err) {
            if (isNetworkError(err)) break; // sem ligação: tenta-se outra vez mais tarde
            failures.set(f.path, (failures.get(f.path) ?? 0) + 1);
            console.warn("[FOLDER_IMPORT]", f.path, err);
          }
        }
      } catch (err) {
        console.warn("[FOLDER_IMPORT] varrimento falhou", err);
      } finally {
        running = false;
        if (imported > 0) {
          const s = useWatcherStore.getState();
          void Promise.all([s.refreshFiles(), s.refreshReport()]).catch(() => {});
          void notifyNative(useAppConfigStore.getState().notificationPrefs, "watcher_detected", "Documentos importados",
            `${plural(imported, "documento arquivado", "documentos arquivados")} a partir das pastas vigiadas.`);
        }
        if (again && !cancelled) { again = false; schedule(500); }
      }
    };
    const schedule = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => { void sweep(); }, ms); };

    const unlisteners: Array<() => void> = [];
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      for (const ev of ["watcher:file_detected", "watcher:identifier_found"]) {
        const un = await listen(ev, () => schedule(SETTLE_SECONDS * 1000 + 500));
        if (cancelled) un(); else unlisteners.push(un);
      }
    })();
    const onRules = () => { failures.clear(); schedule(500); };
    const onOnline = () => schedule(2000);
    window.addEventListener("docid:folder-import-rules", onRules);
    window.addEventListener("online", onOnline);
    const interval = setInterval(() => { void sweep(); }, 60_000);
    schedule(3000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearInterval(interval);
      unlisteners.forEach(u => u());
      window.removeEventListener("docid:folder-import-rules", onRules);
      window.removeEventListener("online", onOnline);
    };
  }, []);
  return null;
}
