export type Catalog = {
  /** The Lucide version these names come from. */
  version: string;
  /** Pairs of a title and its icon names, separated by spaces. */
  categories: string[][];
  /** Former names and search tags, separated by commas. */
  keywords: Record<string, string>;
};

/** Lucide names its components in Pascal case: arrow-down-0-1 is ArrowDown01. */
export const componentName = (name: string) =>
  name.replace(/(?:^|-)([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());

export const iconLabel = (name: string) =>
  name.charAt(0).toUpperCase() + name.slice(1).replaceAll("-", " ");

function rank(name: string, keywords: string[], word: string) {
  if (name === word) return 0;
  if (name.startsWith(word)) return 1;
  if (name.includes("-" + word)) return 2;
  // Former names come first in the list, so an earlier keyword is a closer match.
  const keyword = keywords.indexOf(word);
  if (keyword >= 0) return 3 + keyword / keywords.length;
  if (keywords.some((keyword) => keyword.startsWith(word) || keyword.includes(" " + word)))
    return 4;
  return name.includes(word) ? 5 : undefined;
}

/** Every word must match a name or keyword. The closest names come first. */
export function searchIcons({ keywords }: Catalog, query: string) {
  const words = query
    .toLowerCase()
    .split(/[\s-]+/)
    .filter(Boolean);
  const found: { name: string; score: number }[] = [];
  for (const [name, list] of Object.entries(keywords)) {
    const tags = list.split(",");
    let score = 0;
    for (const word of words) score += rank(name, tags, word) ?? Infinity;
    if (score < Infinity) found.push({ name, score });
  }
  return found
    .sort((a, b) => a.score - b.score || a.name.length - b.name.length)
    .map(({ name }) => name);
}

type IconRow = { title: string } | { start: number; icons: string[] };

/** Lay sections out as heading and icon rows. Each icon keeps its place in one flat list. */
export function iconRows(sections: [title: string, icons: string[]][], columns: number) {
  const rows: IconRow[] = [];
  const icons: string[] = [];
  for (const [title, names] of sections) {
    if (!names.length) continue;
    rows.push({ title });
    for (let i = 0; i < names.length; i += columns)
      rows.push({ start: icons.length + i, icons: names.slice(i, i + columns) });
    icons.push(...names);
  }
  return { rows, icons };
}

/** Move up or down one row of icons, keeping the column where the row is long enough. */
export function moveRow(rows: IconRow[], active: number, step: 1 | -1) {
  const grid = rows.filter((row) => "icons" in row);
  const at = grid.findIndex((row) => active < row.start + row.icons.length);
  const current = grid[at];
  const next = grid.at((at + step) % grid.length);
  if (!current || !next) return active;
  return next.start + Math.min(active - current.start, next.icons.length - 1);
}
