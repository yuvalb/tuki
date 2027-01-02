import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, copyFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { chromium } from "@playwright/test";
import { taskTemp } from "../../../../.github/quality/clean.ts";

const output = mkdtempSync(resolve(taskTemp(), "apex-"));
const dist = resolve(output, "client");
// Keep Vite and the client build plugins out of the cached root TypeScript program.
execFileSync(process.execPath, ["libs/client/scripts/apex/build.ts", dist], { stdio: "inherit" });
const origin = "https://apex.invalid";
const lap = readFileSync("apps/website/src/lap.html", "utf8").replace(
  '<script src="/lap.js">',
  () => "<script>" + readFileSync("apps/website/public/lap.js", "utf8"),
);
await using browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1030, height: 730 },
  deviceScaleFactor: 2,
  timezoneId: "UTC",
  locale: "en-US",
  colorScheme: "dark",
  reducedMotion: "reduce",
  serviceWorkers: "block",
});
page.setDefaultTimeout(10000);
await page.clock.setFixedTime(new Date("2026-12-04T09:00:00Z"));
await page.routeWebSocket("**/*", (socket) => socket.close());
await page.route("**/*", (route) => {
  const url = new URL(route.request().url());
  if (url.origin !== origin) return route.abort();
  if (url.pathname === "/lap.html") return route.fulfill({ body: lap, contentType: "text/html" });
  const path = resolve(
    dist,
    url.pathname === "/" ? "index.html" : "." + decodeURIComponent(url.pathname),
  );
  return path.startsWith(dist + sep) ? route.fulfill({ path }) : route.abort();
});
page.on("pageerror", (error) => {
  throw error;
});
await page.goto(origin);
for (const project of ["Echo Synth", "Neon Arcade", "Drone Fleet"])
  await page.locator('.project button[title="X:/studio/' + project + '"]').click();
for (const name of ["Snoozed", "Settled", "Archived"])
  await page.getByRole("button", { name, exact: true }).waitFor();
const pins = page.getByRole("group", { name: "Pinned bookmarks" });
await pins.waitFor();
assert.deepEqual(
  await pins
    .getByRole("button")
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
  ["Pitwall", "Tracklist", "Crew Radio", "Relaybox"],
);
const icons = pins.locator("img");
assert.equal(await icons.count(), 4);
await icons.evaluateAll((images: HTMLImageElement[]) =>
  Promise.all(images.map((image) => image.decode())),
);
await page.locator("strong").filter({ hasText: "Setup B is 0.52 s faster." }).waitFor();
const chart = page.frameLocator(".inline-visual iframe");
await chart.getByRole("button", { name: "Turn 7" }).click();
assert.equal(await chart.locator("output").innerText(), "+18 km/h at apex");
const box = await page.locator(".inline-visual iframe").boundingBox();
assert.ok(box);
assert.deepEqual(
  [box.x, box.y, box.width, box.height].map(Math.round),
  [277, 222, 726, 380],
  "Update the live chart position in home.css to match the client before replacing the screenshot",
);
await page.mouse.move(1, 1);
await page.locator("textarea:visible").first().focus();
await page.evaluate(() => document.fonts.ready);
// Only the fictional accounts get artwork, and only in this capture.
for (const [name, file] of [
  ["Swiftfin", "swiftfin"],
  ["Emberline", "emberline-io"],
  ["Tidewing", "tidewing"],
] as const) {
  const marks = page.locator(
    'button:is([title^="' + name + ' ·"], [aria-label*="' + name + '"]) .agent-icon:visible',
  );
  await marks.first().waitFor();
  await marks.evaluateAll(
    (icons, svg) => {
      const path = new DOMParser().parseFromString(svg, "image/svg+xml").querySelector("path")!;
      path.setAttribute("fill", path.ownerDocument.documentElement.getAttribute("fill")!);
      for (const icon of icons) {
        icon.setAttribute("viewBox", "0 0 64 64");
        icon.replaceChildren(path.cloneNode(true));
      }
    },
    readFileSync("libs/client/scripts/apex/" + file + ".svg", "utf8"),
  );
}
assert.equal(await page.locator(".agent-icon:visible :is(rect,circle)").count(), 0);
assert.doesNotMatch(await page.locator("body").innerText(), /claude|codex|openai|gpt-|opencode/i);
await page.screenshot({
  path: resolve(output, "apex.png"),
  animations: "disabled",
});
if (process.argv.includes("--update"))
  copyFileSync(resolve(output, "apex.png"), "apps/website/src/assets/apex.png");
console.log(output);
