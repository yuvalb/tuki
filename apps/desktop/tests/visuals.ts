import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

// Prefer the control under test. The rest of the screen is usually empty
// in a story, so using its area would dilute the pixel difference.
const crops = new Map([
  ["workspace-client--project-picker", ".project-picker"],
  ["workspace-project-actions--waiting-for-benchmark", ".job-wait"],
  ["workspace-project-actions--preview-unavailable", ".ws-terminal"],
  ["workspace-phone--pairing", ".pair-phone"],
  ["workspace-phone--camera-unavailable", ".pair-phone"],
  ["workspace-phone--conversation", ".phone"],
  ["workspace-client--snooze-return", "#storybook-root time"],
  ["workspace-client--usage-limit", ".usage-limit"],
  ["workspace-client--phone-usage-limit", ".usage-limit"],
  ["workspace-client--scheduled-resume", ".usage-limit"],
  ["workspace-client--quota-handoff", ".usage-limit"],
  ["workspace-client--comparable-models", ".model-picker"],
  ["workspace-client--interrupted-turn", ".notice"],
  ["workspace-client--agent-icons", "#storybook-root .row"],
  ["workspace-client--approval-review", "#storybook-root .model-picker"],
  ["workspace-client--right-terminal", ".ws-terminal .ws-toolbar"],
  ["workspace-client--child-approval", ".approval"],
  ["workspace-client--uncertain-delivery", ".queued[role=alert]"],
  ["workspace-client--resume-without-replay", ".agent-sessions"],
  ["workspace-client--listing-only", ".agent-sessions"],
  ["workspace-client--share-files", ".share-panel"],
  ["workspace-client--side-chat-tabs", ".side-view"],
  ["workspace-timeline--summary", ".thread-details"],
  ["workspace-client--toolbar", "[aria-label='Thread actions']"],
  ["workspace-client--providers", ".provider-settings"],
  ["workspace-client--providers-unavailable", ".provider-settings"],
  ["workspace-github--decline-link", ".gh-panel"],
  ["workspace-prompt-tools--invalid-link", ".prompt-panel"],
  ["workspace-prompt-tools--untrusted-link", ".prompt-panel"],
]);

const update = process.env.TUKI_UPDATE_VISUALS === "1";
if (update && process.env.CI) throw new Error("CI cannot update visual baselines.");
const visuals = new URL("./visuals/", import.meta.url);

// Keep the original Windows files in place. Other renderers have their own
// references and must never fall back to whichever image happens to match.
export function visualDirectory(platform: string, root = visuals) {
  return platform === "win32" ? root : new URL(encodeURIComponent(platform) + "/", root);
}
const directory = visualDirectory(process.platform);

type Viewport = { width: number; height: number };
interface VisualPage {
  setViewportSize(size: Viewport): Promise<void>;
  evaluate(read: () => Viewport): Promise<Viewport>;
  screenshot(options: { scale: "css" }): Promise<Buffer>;
}

export async function setVisualViewport(page: VisualPage, phone = false) {
  // Windows can clamp a BrowserWindow to the desktop, even when it is hidden.
  // Check both CSS layout and the captured surface before comparing any story.
  const viewport = { width: phone ? 320 : 1100, height: 800 };
  await page.setViewportSize(viewport);
  const layout = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const image = PNG.sync.read(await page.screenshot({ scale: "css" }));
  for (const [name, size] of [
    ["layout", layout],
    ["screenshot", image],
  ] as const) {
    if (size.width !== viewport.width || size.height !== viewport.height) {
      throw new Error(
        `Storybook ${name} expected ${viewport.width}x${viewport.height}, got ${size.width}x${size.height}`,
      );
    }
  }
}

export async function checkVisualInventory(ids: Iterable<string>, root = visuals) {
  const expected = new Set(ids);
  // A local capture can add new stories one platform at a time. An ordinary
  // run requires every reviewed set, even on the other platform.
  const platforms = new Set(update ? [process.platform] : ["win32", "darwin"]);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink())
      throw new Error("Unexpected link in visual baselines: " + entry.name);
    if (!update && entry.isDirectory()) platforms.add(entry.name);
  }
  for (const platform of platforms) {
    const folder = visualDirectory(platform, root);
    if (update) await mkdir(folder, { recursive: true });
    const actual = new Set<string>();
    for (const file of await readdir(folder, { withFileTypes: true })) {
      if (!file.name.endsWith(".png")) continue;
      if (!file.isFile()) throw new Error("Expected a regular baseline file: " + file.name);
      actual.add(file.name.slice(0, -4));
    }
    const missing = update ? [] : [...expected.difference(actual)];
    const stale = [...actual.difference(expected)];
    if (missing.length || stale.length) {
      throw new Error(
        `Storybook baseline inventory differs on ${platform}. Missing: ${missing.join(", ")}. Stale: ${stale.join(", ")}`,
      );
    }
  }
}

function cropFor(id: string) {
  if (id.startsWith("workspace-timeline--")) return crops.get(id) ?? ".thread-timeline";
  if (id.startsWith("workspace-browser--")) return "#storybook-root > div";
  if (id.startsWith("workspace-terminal--")) return ".ws-terminal";
  if (id.startsWith("preferences-settings--notifications-"))
    return ".prefs-section:has([aria-label='On this device'])";
  if (id.startsWith("preferences-phones--")) return ".prefs-section";
  if (
    id.startsWith("preferences-dictation--") &&
    !/--(local-models|model-loading|whisper-loading)$/.test(id)
  )
    return ".prefs-section";
  return crops.get(id);
}

// The story checks the decoded canvas. Also check the final screenshot before
// recording it. These points hit the fourth bar and background in both widths.
export function checkBrowserChart(screenshot: Buffer, id: string) {
  const { width, data } = PNG.sync.read(screenshot);
  const pixel = (x: number, y: number) => {
    const start = (y * width + x) * 4;
    return Array.from(data.subarray(start, start + 4));
  };
  const bar = [79, 73, 124, 255];
  const background = [237, 241, 248, 255];
  expect(pixel(300, 270), "Missing browser chart bar").toEqual(bar);
  expect(pixel(240, 220), "Missing browser chart background").toEqual(background);
  if (id === "workspace-browser--screenshot-attached") {
    expect(pixel(27, 422), "Missing chart thumbnail bar").toEqual(bar);
    expect(pixel(15, 414), "Missing chart thumbnail background").toEqual(background);
  }
}

export async function checkVisual(page: Page, id: string) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  const crop = cropFor(id);
  const focus = page.locator(
    crop ??
      '[role="dialog"]:visible, #storybook-root > .transcript, #storybook-root > div > .transcript',
  );
  const target = crop || (await focus.count()) === 1 ? focus : page;
  const capture = () =>
    target.screenshot({
      animations: "disabled",
      // Chromium paints native indeterminate progress outside CSS animation time.
      style: `
      progress:indeterminate { appearance: none }
      progress:indeterminate::-webkit-progress-bar {
        border-radius: 1em;
        background: linear-gradient(to right, var(--panel-line) 40%, var(--accent) 40% 60%, var(--panel-line) 60%);
      }
    `,
      caret: "hide",
      scale: "css",
    });
  if (id === "workspace-browser--invalid-address") {
    // Chromium animates the native validation bubble outside the document.
    // Sample across the animation before comparing with the unchanged pixel budget.
    let previous: Buffer | undefined;
    await expect
      .poll(
        async () => {
          const frame = await capture();
          const stable = previous?.equals(frame);
          previous = frame;
          return stable;
        },
        { intervals: [500] },
      )
      .toBe(true);
  }
  // The play interaction scrolls the timeline. On macOS the native overlay
  // fades during accessibility checks. Show it again at the exact same offset.
  if (process.platform === "darwin" && id === "workspace-client--project-activity-timeline") {
    await page.evaluate(async () => {
      const panel = document.querySelector(".project-activity")?.parentElement;
      if (!panel) throw new Error("Missing timeline viewport");
      const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
      const initial = panel.scrollTop;
      panel.scrollTop = initial + (initial > 0 ? -1 : 1);
      await frame();
      if (panel.scrollTop === initial) throw new Error("Timeline no longer scrolls");
      panel.scrollTop = initial;
      await frame();
      if (panel.scrollTop !== initial) throw new Error("Timeline lost its position");
    });
  }
  const screenshot = await capture();
  if (id === "workspace-client--empty-project") {
    // The whole mark fits inside the full-page diff tolerance. Sample the diagonal
    // cutout against the solid wing in the actual 1x raster instead.
    const mark = PNG.sync.read(await page.locator(".brand img").screenshot({ scale: "css" }));
    expect([mark.width, mark.height]).toEqual([26, 26]);
    const red = (x: number, y: number) => mark.data[(y * mark.width + x) * 4]!;
    const gap = (red(5, 6) + red(7, 7) + red(8, 8) + red(9, 9)) / 4;
    expect(Math.abs(red(7, 10) - gap), "Keep the wing gap visible").toBeGreaterThan(175);
  }
  if (
    id === "workspace-browser--screenshot-attached" ||
    (id.startsWith("workspace-browser--") &&
      (await page.locator('canvas[aria-label="Page"]').count()))
  )
    checkBrowserChart(screenshot, id);
  const baseline = new URL(id + ".png", directory);
  if (update) {
    await writeFile(baseline, screenshot);
    return id;
  }

  const expected = PNG.sync.read(await readFile(baseline));
  const { width, height, data } = PNG.sync.read(screenshot);
  const output = "test-results/visuals/" + id;
  if (expected.width !== width || expected.height !== height) {
    await mkdir("test-results/visuals", { recursive: true });
    await writeFile(output + "-actual.png", screenshot);
    throw new Error(`${id} expected ${expected.width}x${expected.height}, got ${width}x${height}`);
  }
  // Pixelmatch ignores antialiased edges. Allow a further 0.3% of pixels
  // for small font rasterization differences between runners on the same platform.
  const diff = new PNG({ width, height });
  const changed = pixelmatch(expected.data, data, diff.data, width, height, { threshold: 0.12 });
  if (changed > width * height * 0.003) {
    await mkdir("test-results/visuals", { recursive: true });
    await writeFile(output + "-actual.png", screenshot);
    await writeFile(output + "-diff.png", PNG.sync.write(diff));
    throw new Error(
      `${id} changed ${changed} pixels. Compare tests/visuals/${baseline.href.slice(visuals.href.length)} with ${output}-diff.png.`,
    );
  }
  return id;
}
