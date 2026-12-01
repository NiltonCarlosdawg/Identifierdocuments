/** Texto de pesquisa para ILIKE '%…%': escapa %, _ e \ para serem procurados à letra. */
export function likePattern(q: string): string {
  return `%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
