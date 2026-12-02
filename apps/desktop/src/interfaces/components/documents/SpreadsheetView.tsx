import { useEffect, useState } from "react";
import type { WorkBook } from "xlsx";
import { Loader2 } from "lucide-react";
import { columnName, looksNumeric, sheetData, type SheetData } from "./spreadsheet";

/**
 * Grelha de uma folha de cálculo, como no Excel: letras das colunas e números das linhas fixos,
 * células unidas e separadores das folhas em baixo. Só mostra; não edita nem calcula fórmulas.
 */
export function SpreadsheetGrid({ data, compact = false, minCols = 0 }: { data: SheetData; compact?: boolean; /** Colunas vazias até este número, para a grelha encher o espaço como no Excel. */ minCols?: number }) {
  if (data.rows.length === 0) {
    return <div className="flex h-full min-h-32 items-center justify-center text-xs text-neutral-500">Folha vazia.</div>;
  }
  const cell = compact ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-1 text-[13px]";
  const shown = Math.max(data.cols, minCols);
  return (
    <table className="border-separate border-spacing-0 bg-white text-neutral-900" data-testid="sheet-grid">
      <thead>
        <tr>
          <th className="sticky left-0 top-0 z-30 min-w-[2.75rem] border-b border-r border-neutral-300 bg-neutral-100" />
          {Array.from({ length: shown }, (_, c) => (
            <th key={c} scope="col" className={`sticky top-0 z-20 min-w-[5.5rem] border-b border-r border-neutral-300 bg-neutral-100 font-medium text-neutral-500 ${cell}`}>
              {columnName(data.firstCol + c)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {data.rows.map((row, r) => (
          <tr key={r}>
            <th scope="row" className={`sticky left-0 z-10 border-b border-r border-neutral-300 bg-neutral-100 text-right font-medium tabular-nums text-neutral-500 ${cell}`}>
              {data.firstRow + r + 1}
            </th>
            {Array.from({ length: shown }, (_, c) => {
              const key = `${r}:${c}`;
              if (data.covered.has(key)) return null;
              const span = data.merges.get(key);
              const v = row[c] ?? "";
              return (
                <td key={c} rowSpan={span?.rowSpan} colSpan={span?.colSpan}
                  className={`max-w-[24rem] truncate whitespace-nowrap border-b border-r border-neutral-200 ${cell} ${looksNumeric(v) ? "text-right tabular-nums" : ""} ${span ? "text-center align-middle" : ""}`}
                  title={v.length > 40 ? v : undefined}>
                  {v}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Folha de cálculo completa: separadores das folhas, grelha com scroll e aviso quando há cortes. */
export default function SpreadsheetView({ workbook }: { workbook: WorkBook }) {
  const names = workbook.SheetNames;
  const [active, setActive] = useState(names[0] ?? "");
  const [data, setData] = useState<SheetData | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    void sheetData(workbook, active).then(d => { if (!cancelled) setData(d); });
    return () => { cancelled = true; };
  }, [workbook, active]);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-docid-border bg-white" data-testid="spreadsheet-view">
      <div className="min-h-0 flex-1 overflow-auto">
        {data ? <SpreadsheetGrid data={data} minCols={20} /> : (
          <div className="flex h-40 items-center justify-center gap-2 text-xs text-neutral-500"><Loader2 className="h-4 w-4 animate-spin" /> A abrir a folha...</div>
        )}
      </div>
      {data && (data.truncatedRows || data.truncatedCols) && (
        <p className="border-t border-neutral-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900" data-testid="sheet-truncated">
          A mostrar {data.truncatedRows ? `as primeiras ${data.rows.length.toLocaleString("pt-PT")} de ${data.totalRows.toLocaleString("pt-PT")} linhas` : "todas as linhas"}
          {data.truncatedCols ? ` e as primeiras ${data.cols} colunas` : ""}. Para ver tudo, use "Abrir" no Excel.
        </p>
      )}
      <div role="tablist" aria-label="Folhas" className="flex shrink-0 gap-0.5 overflow-x-auto border-t border-neutral-300 bg-neutral-100 px-2 pt-1">
        {names.map(n => (
          <button key={n} type="button" role="tab" aria-selected={n === active} onClick={() => setActive(n)}
            className={`-mt-px whitespace-nowrap rounded-b-md border border-t-0 px-3 py-1.5 text-xs transition ${n === active
              ? "border-neutral-300 bg-white font-semibold text-emerald-700"
              : "border-transparent text-neutral-600 hover:bg-neutral-200"}`}>
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}
