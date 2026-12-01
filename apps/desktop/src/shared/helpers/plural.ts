/** "1 identificador", "3 identificadores": número com a palavra no singular ou no plural. */
export function plural(n: number, singular: string, pluralForm: string): string {
  return `${n.toLocaleString("pt-PT")} ${n === 1 ? singular : pluralForm}`;
}
