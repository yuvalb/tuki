import assert from "node:assert/strict";
import type { Browser } from "@playwright/test";
import {
  checkDeviceLinks,
  checkWorkspace,
  reportFailure,
  runPreview,
} from "../../../.github/quality/site-preview.ts";

async function checkWebsite(browser: Browser, origin: string) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  for (const width of [320, 390, 639, 640, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal((await page.goto(origin))?.status(), 200);
    assert.equal(
      await page.getByRole("link", { name: "Docs", exact: true }).getAttribute("href"),
      "https://docs.tuki.run",
    );
    const preview = page.getByRole("link", { name: "Verify & install" }).first();
    assert.ok(await preview.isVisible(), "Show the preview link");
    assert.equal(await preview.getAttribute("href"), "https://docs.tuki.run/nightly");
    const home = page.getByRole("link", { name: "Tuki home" });
    const [bird, wordmark] = await home.locator("svg path").evaluateAll((paths) =>
      paths.map((path) => {
        const { left, right, width } = path.getBoundingClientRect();
        return { left, right, width };
      }),
    );
    assert.ok(
      bird && wordmark && bird.width >= 24 && bird.right < wordmark.left && wordmark.width >= 48,
      "Keep the kingfisher visible beside the Tuki wordmark",
    );
    // The fallback font can be wider. The last link once wrapped below the logo on Linux.
    for (const spacing of ["normal", "0.05em"]) {
      const header = page.locator("header");
      await header.evaluate((node, value) => (node.style.letterSpacing = value), spacing);
      const last = await header.getByRole("link", { name: "GitHub" }).boundingBox();
      const logo = await home.boundingBox();
      assert.ok(last && logo && last.y < logo.y + logo.height, "Keep the header on one line");
      assert.ok(logo.width >= 48 && last.x + last.width <= width, "Fit the header on screen");
    }
    assert.ok(
      await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].some(({ status }) => status === "loaded");
      }),
      "Load the site font under the page’s own policy",
    );
    // Astro once dropped the line break before a link and joined it to the previous word.
    const joined = await page
      .locator("main p a, footer p a")
      .evaluateAll((links) =>
        links
          .filter(
            ({ previousSibling, nextSibling }) =>
              /[\w,.]$/.test(previousSibling?.textContent ?? "") ||
              /^\w/.test(nextSibling?.textContent ?? ""),
          )
          .map((link) => link.textContent),
      );
    assert.deepEqual(joined, [], "Keep a space around each link");
    const social = await page.locator('meta[property="og:image"]').getAttribute("content");
    assert.match(social ?? "", /^https:\/\/tuki\.run\/_astro\/social\..+\.png$/);
    const img = page.locator("main picture img");
    const alt = (await img.getAttribute("alt")) ?? "";
    assert.match(alt, /Four pinned bookmarks/);
    assert.match(alt, /Setup B gains 18 km\/h/);
    await checkWorkspace(img, "/apex.", true);
    assert.equal(
      await img.evaluate((el: HTMLImageElement) => el.naturalWidth),
      width < 640 ? 515 : 1030,
    );
    if (width === 1440) {
      const chart = page.frameLocator(".workspace iframe");
      await chart.getByRole("button", { name: "Turn 3" }).click({ timeout: 5000 });
      assert.equal(await chart.locator("output").innerText(), "+4 km/h at apex");
      await page.setViewportSize({ width: 840, height: 900 });
      assert.equal(await page.locator(".workspace iframe").isVisible(), false);
      await page.setViewportSize({ width, height: 900 });
    }
    await page.getByRole("button", { name: "Explore lap data" }).click();
    const dialog = page.frameLocator("dialog iframe");
    await dialog.getByRole("button", { name: "Turn 12" }).click({ timeout: 5000 });
    assert.equal(await dialog.locator("output").innerText(), "-3 km/h at apex");
    assert.ok(await dialog.locator("html").evaluate((el) => el.scrollWidth <= innerWidth));
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "hidden" });
    const bookmarks = page.getByRole("link", { name: "Desktop bookmarks" });
    assert.ok(await bookmarks.isVisible());
    assert.equal(await bookmarks.getAttribute("href"), "https://docs.tuki.run/guides/bookmarks");
    await checkDeviceLinks(page.locator("main"), "https://docs.tuki.run");
    const box = await img.boundingBox();
    assert.ok(box && box.width >= Math.min(width * 0.8, 1000));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.close();
  const license = await fetch(origin + "/fonts/schibsted-grotesk-OFL.txt");
  assert.match(await license.text(), /SIL OPEN FONT LICENSE/i, "Publish the font’s license");
  await checkDownloads(browser, origin);
}

async function checkDownloads(browser: Browser, origin: string) {
  const releases = "https://github.com/celium-io/tuki/releases";
  const api = "https://api.github.com/repos/celium-io/tuki/releases?*";
  const version = "0.1.0-nightly.20261231.1237";
  const windows = "Tuki-Setup-" + version + "-x64.exe";
  const mac = "Tuki-" + version + "-mac-arm64.dmg";
  const linux = "Tuki-" + version + "-linux-x86_64.AppImage";
  const deb = "Tuki-" + version + "-linux-amd64.deb";
  const assets = [windows, mac, linux, deb, "SHA256SUMS"].map((name) => ({
    name,
    state: "uploaded",
  }));
  const nightly = {
    tag_name: "v" + version,
    draft: false,
    prerelease: true,
    immutable: true,
    assets,
  };
  for (const [platform, expected, file] of [
    ["Windows", "Download for Windows", windows],
    ["macOS", "Download for macOS", mac],
    ["Linux", "Download for Linux", linux],
    ["Android", "View releases", deb],
    ["iPad", "View releases", deb],
    ["unknown", "View releases", deb],
  ] as const) {
    const page = await browser.newPage({
      userAgent:
        platform === "iPad" ? "Macintosh" : platform === "Android" ? "Linux Android" : platform,
    });
    page.setDefaultTimeout(5000);
    await page.addInitScript((os) => {
      Object.defineProperty(navigator, "userAgentData", {
        value: {
          platform: os === "Android" ? "Linux" : os === "iPad" ? "macOS" : os,
        },
      });
      Object.defineProperty(navigator, "maxTouchPoints", {
        value: os === "iPad" ? 5 : 0,
      });
    }, platform);
    let requests = 0;
    await page.route(api, (route) => {
      requests++;
      return route.fulfill({
        json: [{ ...nightly, tag_name: "v1.0.0" }, nightly],
      });
    });
    await page.route(releases + "/download/**", (route) => route.fulfill({ status: 204 }));
    await page.goto(origin);
    assert.equal(requests, 0);
    const primary = page.getByRole("link", { name: expected });
    assert.equal(await primary.getAttribute("href"), releases);
    const target = page.waitForRequest(releases + "/download/**");
    if (file === deb) {
      await page.locator("summary").click();
      await page.getByRole("button", { name: /amd64/ }).click();
    } else await primary.click();
    assert.equal((await target).url(), releases + "/download/v" + version + "/" + file);
    assert.equal(requests, 1);
    await page.close();
  }

  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  for (const reply of [
    { status: 403 },
    { json: [{ ...nightly, immutable: false }] },
    { json: [{ ...nightly, assets: assets.slice(0, -1) }] },
    { json: [{ ...nightly, assets: assets.slice(1) }] },
  ]) {
    await page.route(api, (route) => route.fulfill(reply));
    await page.goto(origin);
    await page.locator("summary").click();
    await page.getByRole("button", { name: /Windows/ }).click();
    assert.equal(await page.getByRole("status").getByRole("link").getAttribute("href"), releases);
    await page.unroute(api);
  }
  await page.close();
  const plain = await browser.newPage({ javaScriptEnabled: false });
  await plain.goto(origin);
  assert.equal(
    await plain.getByRole("link", { name: "View releases" }).getAttribute("href"),
    releases,
  );
  assert.equal(await plain.locator("button:visible").count(), 0);
  assert.ok(await plain.locator("picture img").isVisible());
  await plain.close();
}

runPreview("website", checkWebsite).catch(reportFailure);
