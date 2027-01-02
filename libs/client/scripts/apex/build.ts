import { build } from "vite";
import { clientPlugins } from "../build.ts";

const outDir = process.argv[2];
if (!outDir) throw Error("Provide the temporary client output directory");
await build({
  root: import.meta.dirname,
  configFile: false,
  plugins: clientPlugins(),
  logLevel: "error",
  build: { outDir, minify: false },
});
