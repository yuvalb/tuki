// Each choice gets its own FNV-1a seed and first Mulberry32 draw. Adding a
// decoration must never change the bird. Keep the v1 keys and option order stable.
export function choice(id: string, part: string, count: number) {
  const key = "plumage/v1/" + part + "/" + id;
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  let n = (hash + 0x6d2b79f5) | 0;
  n = Math.imul(n ^ (n >>> 15), n | 1);
  n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
  return Math.floor((((n ^ (n >>> 14)) >>> 0) / 4294967296) * count);
}

type Pixel = readonly [x: number, y: number];
export type Layer = { color: string; pixels: Pixel[] };

const ink = "#281c36";
export const colors = {
  k: ink,
  w: "#fffcf3",
  g: "#72d238",
  G: "#37844d",
  l: "#c7ff55",
  t: "#f7c34c",
  u: "#ffe68a",
  v: "#d56e39",
};

// All stamps share the same origin at the top of the perch, between the feet.
export function drawing(palette: Record<string, string>) {
  const stride = 1024; // Rows must also fit the 520-pixel grass strip.
  const cells = new Map<number, [number, number, string]>();
  function set(x: number, y: number, key: string) {
    cells.set(y * stride + x, [x, y, palette[key]!]);
  }

  function stamp(x: number, y: number, rows: readonly string[]) {
    rows.forEach((row, dy) => {
      for (let dx = 0; dx < row.length; dx++) {
        const key = row[dx]!;
        if (key !== ".") set(x + dx, y + dy, key);
      }
    });
  }

  function layers(outline = false) {
    if (outline) {
      // Adding the border mutates cells. Only visit the original silhouette.
      const silhouette = Array.from(cells.values());
      for (const [x, y] of silhouette) {
        border(x - 1, y);
        border(x + 1, y);
        border(x, y - 1);
        border(x, y + 1);
      }
    }
    const byColor = new Map<string, Pixel[]>();
    for (const [x, y, color] of cells.values()) {
      let pixels = byColor.get(color);
      if (!pixels) {
        pixels = [];
        byColor.set(color, pixels);
      }
      pixels.push([x, y]);
    }
    return Array.from(byColor, ([color, pixels]) => ({ color, pixels }));
  }

  function border(x: number, y: number) {
    if (!cells.has(y * stride + x)) set(x, y, "k");
  }

  return { set, stamp, layers };
}

/** One SVG path per color, merging horizontal runs. */
export function pixelPath(pixels: readonly Pixel[]) {
  const sorted = [...pixels].sort(([x, y], [a, b]) => y - b || x - a);
  let d = "";
  for (let i = 0; i < sorted.length;) {
    const [x, y] = sorted[i++]!;
    let run = 1;
    while (sorted[i]?.[1] === y && sorted[i]![0] <= x + run) {
      run = sorted[i++]![0] - x + 1;
    }
    d += `M${x} ${y}h${run}v1h-${run}z`;
  }
  return d;
}
