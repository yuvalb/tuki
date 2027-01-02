import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://tuki.run",
  // Cloudflare serves /page and drops a trailing slash, so links and canonicals use that form.
  trailingSlash: "never",
  // The JSX default joins a link to the word on the line above it.
  compressHTML: true,
  build: { format: "file", inlineStylesheets: "always" },
  // Keep images in files so the strict Content-Security-Policy never needs data: URLs.
  vite: { build: { assetsInlineLimit: 0 } },
  server: { port: Number(process.env.PORT ?? 4321) },
});
