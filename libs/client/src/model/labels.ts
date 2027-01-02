import type { ThreadLabel } from "@tuki/protocol";

export function nextLabelColor(labels: readonly ThreadLabel[]) {
  const palette = ["#9771ee", "#ef5962", "#e69d34", "#25b790", "#489afa", "#da62ad"];
  return (
    palette.find((color) => !labels.some((l) => l.color.toLowerCase() === color)) ??
    palette[labels.length % palette.length]!
  );
}

export function labelToken(name: string) {
  return "label:" + (/\s/.test(name) ? '"' + name + '"' : name);
}

export function labelQuery(query: string, labels: readonly ThreadLabel[], any = false) {
  const include: string[] = [],
    exclude: string[] = [];
  let empty = false;
  const text = query
    .replace(
      /(^|\s)(no:label|(-?)label:(?:"([^"]+)"|([^"\s]+)))(?=\s|$)/gi,
      (_, _prefix, token, negative, quoted, word) => {
        if (token.toLowerCase() === "no:label") empty = true;
        else {
          const id =
            labels.find((l) => l.name.toLowerCase() === (quoted ?? word).toLowerCase())?.id ?? "";
          (negative ? exclude : include).push(id);
        }
        return "";
      },
    )
    .trim();
  return {
    text,
    include,
    exclude,
    empty,
    filtered: empty || !!include.length || !!exclude.length,
    matches(ids: readonly string[] = []) {
      return (
        (!empty || !ids.length) &&
        !exclude.some((id) => ids.includes(id)) &&
        (!include.length ||
          (any ? include.some((id) => ids.includes(id)) : include.every((id) => ids.includes(id))))
      );
    },
  };
}
