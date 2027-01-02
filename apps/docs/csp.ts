import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";

// Starlight sets the theme and restores the sidebar with inline scripts that Astro's own CSP
// does not hash. After the build, give each page a policy that allows exactly its inline
// scripts. public/_headers holds the directives a meta tag cannot carry.
function inlineScriptPolicy(html: string) {
  const hashes = new Set<string>();
  for (const [, attributes = "", body = ""] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\ssrc=/.test(attributes)) continue;
    hashes.add("'sha256-" + createHash("sha256").update(body).digest("base64") + "'");
  }
  // Pagefind runs its search index as WebAssembly.
  const beacon = "https://static.cloudflareinsights.com/beacon.min.js";
  return ["script-src 'self' 'wasm-unsafe-eval'", beacon, beacon + "/", ...hashes].join(" ");
}

function addPolicy(html: string) {
  const head = /<head>(\s*<meta charset="utf-8">)?/i.exec(html);
  if (!head) throw new Error("Page has no <head> for its script policy");
  const meta = `<meta http-equiv="content-security-policy" content="${inlineScriptPolicy(html)}">`;
  const at = head.index + head[0].length;
  return html.slice(0, at) + meta + html.slice(at);
}

export default function csp(): AstroIntegration {
  return {
    name: "tuki-inline-script-policy",
    hooks: {
      "astro:build:done": async ({ dir }) => {
        const root = fileURLToPath(dir);
        for (const file of await readdir(root, { recursive: true })) {
          if (!file.endsWith(".html")) continue;
          const path = root + "/" + file;
          await writeFile(path, addPolicy(await readFile(path, "utf8")));
        }
      },
    },
  };
}
