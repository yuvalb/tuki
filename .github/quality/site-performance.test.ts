import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkReports, measure } from "./site-performance.ts";

const url = "http://127.0.0.1:4321/";
const screenshots = {
  docs: { mobile: "workspace-chat", desktop: "workspace-review" },
  website: { mobile: "apex", desktop: "apex" },
};
function report(
  mode: "mobile" | "desktop" = "mobile",
  kib = 55,
  site: "docs" | "website" = "website",
) {
  return {
    finalDisplayedUrl: url,
    configSettings: { formFactor: mode },
    categories: { performance: { score: 0.95 } },
    audits: {
      "largest-contentful-paint": { numericValue: 2000 },
      "cumulative-layout-shift": { numericValue: 0.05 },
      "total-blocking-time": { numericValue: 100 },
      "total-byte-weight": { numericValue: kib * 1024 },
      "network-requests": {
        details: {
          items: [
            {
              url: url + "_astro/" + screenshots[site][mode] + ".webp",
              statusCode: 200,
            },
          ],
        },
      },
    },
  };
}

test("each metric uses the median of three valid runs and includes the boundary", () => {
  type Fixture = ReturnType<typeof report>;
  const check = (...runs: Fixture[]) => checkReports("website", "mobile", url, runs);
  for (const [name, regress] of [
    ["performance", (r) => (r.categories.performance.score = 0.94)],
    ["largest-contentful-paint", (r) => r.audits["largest-contentful-paint"].numericValue++],
    ["cumulative-layout-shift", (r) => (r.audits["cumulative-layout-shift"].numericValue += 0.001)],
    ["total-blocking-time", (r) => r.audits["total-blocking-time"].numericValue++],
    ["total-byte-weight", (r) => r.audits["total-byte-weight"].numericValue++],
  ] satisfies [string, (r: Fixture) => void][]) {
    const bad = report();
    regress(bad);
    check(report(), bad, report());
    assert.throws(() => check(bad, report(), bad), new RegExp(name));
  }
  assert.throws(() => check(), /three/);
  assert.throws(() => check(report(), report()), /three/);
  for (const damage of [
    (r) => Object.assign(r, { runtimeError: { message: "NO_FCP" } }),
    (r) => (r.finalDisplayedUrl += "404"),
    (r) => (r.configSettings.formFactor = "desktop"),
    (r) => Object.assign(r.categories.performance, { score: null }),
    (r) => (r.categories.performance.score = 100),
    (r) => (r.audits["total-byte-weight"].numericValue = 0),
    (r) => (r.audits["total-blocking-time"].numericValue = NaN),
    (r) => Reflect.deleteProperty(r.audits, "largest-contentful-paint"),
    (r) => (r.audits["network-requests"].details.items = []),
  ] satisfies ((r: Fixture) => void)[]) {
    const broken = report();
    damage(broken);
    assert.throws(() => check(report(), broken, report()));
  }
});

test("a slow first page load on a fresh runner is never one of the measured runs", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "site-performance-"));
  const cwd = process.cwd();
  using _restore = { [Symbol.dispose]: () => process.chdir(cwd) };
  process.chdir(dir.path);
  const loads: string[] = [];
  let slow = 1;
  const collect: Parameters<typeof measure>[3] = async (_url, _chrome, mode, runs, folder) => {
    const reports = join(folder, ".lighthouseci");
    rmSync(reports, { recursive: true, force: true });
    mkdirSync(reports);
    for (let run = 0; run < runs; run++) {
      const result = report(mode);
      if (loads.length < slow) result.audits["total-blocking-time"].numericValue = 1500;
      loads.push(mode);
      writeFileSync(join(reports, "lhr-" + run + ".json"), JSON.stringify(result));
    }
  };
  const origin = url.slice(0, -1);
  await measure("website", origin, "chrome", collect);
  assert.deepEqual(loads, [...Array(4).fill("mobile"), ...Array(3).fill("desktop")]);
  // Two slow loads after the unmeasured one are a page problem and still fail.
  loads.length = 0;
  slow = 3;
  await assert.rejects(
    measure("website", origin, "chrome", collect),
    /mobile total-blocking-time median 1500 .* \(runs 100,1500,1500\)/,
  );
});

test("each site and device has its own transfer ceiling", () => {
  for (const [site, mode, kib] of [
    ["docs", "mobile", 300],
    ["docs", "desktop", 300],
    ["website", "mobile", 55],
    ["website", "desktop", 125],
  ] as const) {
    const run = (size: number, shown: "docs" | "website" = site) =>
      checkReports(
        site,
        mode,
        url,
        Array.from({ length: 3 }, () => report(mode, size, shown)),
      );
    run(kib);
    assert.throws(() => run(kib + 1), /total-byte-weight/);
    const other = site === "docs" ? "website" : "docs";
    assert.throws(() => run(kib, other), /workspace screenshot/);
  }
});
