import type { IconColor } from "@tuki/protocol";
import { PROJECT_ICONS, PROJECT_ICON_MODIFIERS } from "@tuki/protocol/constants";
type Suggestion = { suggestedIcon: string; suggestedColor: IconColor };
type Appearance = Suggestion & { icon?: string; color?: IconColor };
const palette: IconColor[] = ["blue", "teal", "purple", "orange", "green", "pink", "yellow", "red"];

export function suggestProject(
  name: string,
  all: Record<string, Appearance>,
  legacy: Record<string, string>,
): Suggestion {
  const words = new Set(name.toLowerCase().split(/[^\p{L}\p{N}]+/u));
  let best = 0,
    match: (typeof PROJECT_ICONS)[number] | undefined;
  for (const rule of PROJECT_ICONS) {
    const score = rule[2]
      .split(" ")
      .filter((word) => words.has(word))
      .reduce((n, word) => n + (PROJECT_ICON_MODIFIERS.includes(word) ? 1 : 2), 0);
    if (score > best) {
      match = rule;
      best = score;
    } else if (score === best) match = undefined;
  }
  let suggestedIcon: string = match?.[0] ?? "folder";
  const existing = Object.entries(all)
    .filter(([root]) => !legacy[root])
    .map(([, a]) => a);
  const used = (icon: string) => existing.filter((a) => (a.icon ?? a.suggestedIcon) === icon);
  let preferred: IconColor = match?.[1] ?? "blue";
  if (suggestedIcon === "sprout" && used("leaf").length < used("sprout").length) {
    suggestedIcon = "leaf";
    preferred = "teal";
  }
  const colors = used(suggestedIcon).map((a) => a.color ?? a.suggestedColor);
  const from = palette.indexOf(preferred);
  const rotated = palette.slice(from).concat(palette.slice(0, from));
  const count = (c: IconColor) => colors.filter((color) => color === c).length;
  const suggestedColor = rotated.reduce((a, b) => (count(a) <= count(b) ? a : b));
  return { suggestedIcon, suggestedColor };
}
