import { expect, type Page } from "@playwright/test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ hasTouch: true, viewport: { width: 390, height: 780 } });

async function seed(desktop: Page, dir: string, sparse = false) {
  const threadId = crypto.randomUUID();
  await desktop.evaluate(
    async ({ id, dir, sparse }) => {
      const thread = {
        id,
        workspace: dir,
        provider: "claude",
        title: "Field logs",
        updated: Date.now(),
      };
      const entries = Array.from({ length: 10000 }, (_, position) => ({
        threadId: id,
        position,
        type: position % 2 || (sparse && position >= 9900) ? "agent" : "user",
        time: thread.updated,
        text:
          (position === 10 || position === 5001 ? "Sample: " : "") +
          (position % 2 && position !== 9999 ? "**Field** log " : "Field log ") +
          position,
      }));
      await window.tuki.remote.request({
        type: "importThread",
        data: { thread, entries, usage: [] },
      });
    },
    { id: threadId, dir, sparse },
  );
  return threadId;
}

test("Find visits repeated words before advancing to another message", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("river river river");
  await prompt.press("Enter");
  for (const page of [desktop, web]) {
    await expect(page.getByText("Received: river river river")).toBeVisible();
    await page.keyboard.press("Control+f");
    const input = page.getByRole("searchbox", { name: "Find in thread" });
    await input.fill("river");
    await expect(page.locator(".thread-find output")).toHaveText("1 of 6");
    await input.press("Enter");
    await expect
      .poll(() => page.evaluate(() => [...CSS.highlights.get("thread-match")!][0]?.startOffset))
      .toBe(6);
    await input.press("Shift+Enter");
    await input.press("Shift+Enter");
    await expect(page.locator(".thread-find output")).toHaveText("6 of 6");
    await expect
      .poll(() => page.evaluate(() => [...CSS.highlights.get("thread-match")!][0]?.startOffset))
      .toBe(22);
  }
});

test("Find can reveal a link destination hidden by Markdown", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("[river](https://example.invalid/river)");
  await prompt.press("Enter");
  await expect(page.locator(".prose").getByRole("link", { name: "river" })).toBeVisible();
  await page.keyboard.press("Control+f");
  const input = page.getByRole("searchbox", { name: "Find in thread" });
  await input.fill("river");
  await input.press("Shift+Enter");
  await expect(page.locator(".thread-find output")).toHaveText("4 of 4");
  await expect(page.locator(".prose")).toContainText("example.invalid/river");
  await expect
    .poll(() => page.evaluate(() => [...CSS.highlights.get("thread-match")!][0]?.startOffset))
    .toBe(42);
});

test("10,000 messages stay navigable and searchable from desktop and touch", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const threadId = await seed(desktop, workspace.dir);
  for (const page of [desktop, web]) {
    const start = performance.now();
    await page.evaluate(
      (threadId) =>
        window.tuki.remote.request({
          type: "thread",
          threadId,
          action: { type: "selectThread" },
        }),
      threadId,
    );
    const latest = page.getByText("Field log 9999", { exact: true });
    await expect(latest).toBeInViewport();
    const rendered = await page.locator(".message").count();
    console.log(
      page === desktop ? "Desktop" : "Touch",
      Math.round(performance.now() - start),
      "ms until latest row visible,",
      rendered,
      "mounted messages",
    );
    expect(rendered).toBeLessThan(80);
    await expect(page.locator('[data-position="10"]')).toHaveCount(0);
    if (page === web) {
      await expect(page.locator('[data-position="9999"] .message-meta')).toHaveCSS("opacity", "1");
      expect(await page.locator(".chat").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        true,
      );
      await page.getByRole("button", { name: "Thread menu" }).tap();
      await page.getByRole("menuitem", { name: "Find in thread" }).tap();
    } else await page.keyboard.press("Control+f");
    const search = page.getByRole("searchbox", { name: "Find in thread" });
    await search.fill("Sample: Field log 5001");
    await expect(page.locator(".thread-find output")).toHaveText("1 of 1");
    await expect(page.locator('[data-search-match="true"]')).toHaveAttribute(
      "data-position",
      "5001",
    );
    await search.fill("Sample:");
    const match = page.locator('[data-search-match="true"]');
    await expect(match).toHaveAttribute("data-position", "10");
    await expect(match.locator(".bubble")).toHaveText("Sample: Field log 10");
    await expect(match).toBeInViewport();
    await page.getByRole("button", { name: "Next match" }).click();
    await expect(match).toHaveAttribute("data-position", "5001");
    await expect(match.locator(".prose")).toHaveText("Sample: Field log 5001");
    await expect(match).toBeInViewport();
    await page.getByRole("button", { name: "Close search" }).click();
    await expect(latest).toBeInViewport();
    await page.keyboard.press("Control+f");
    await expect(search).toHaveValue("");
    await expect(match).toHaveCount(0);
    await search.press("Escape");
    await expect(latest).toBeInViewport();
    await page.locator(".transcript-scroll").evaluate((element) => element.scrollTo(0, 0));
    await expect(page.getByText("Field log 0", { exact: true })).toBeInViewport();
    await page.getByRole("button", { name: "Jump to latest" }).click();
    await expect(latest).toBeInViewport();
  }
  const message = web.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Check the latest entry");
  await web.getByRole("button", { name: "Send message" }).tap();
  for (const page of [desktop, web])
    await expect(page.getByText("Received: Check the latest entry")).toBeInViewport();
  // A second viewer reading earlier messages must stay put as output arrives.
  await desktop.locator(".transcript-scroll").evaluate((element) => element.scrollTo(0, 0));
  const first = desktop.getByText("Field log 0", { exact: true });
  await expect(first).toBeInViewport();
  await message.fill("Read again");
  await web.getByRole("button", { name: "Send message" }).tap();
  await expect(web.getByText("Received: Read again")).toBeInViewport();
  await expect(first).toBeInViewport();
  await desktop.getByRole("button", { name: "Jump to latest" }).click();
  await expect(desktop.getByText("Received: Read again")).toBeInViewport();
});

async function typeWhileStreaming(
  page: Page,
  dir: string,
  device: "Desktop" | "Paired touch",
  paragraphs = false,
) {
  // Exercise the highest update rate, including each line of an open code fence.
  if (!paragraphs) {
    if (device === "Desktop") await page.keyboard.press("Control+,");
    else await button(page, "Thread options").tap();
    await page
      .getByRole("group", { name: "Streaming mode" })
      .getByRole("button", { name: "Tokens" })
      .click();
    if (device === "Desktop") await page.keyboard.press("Escape");
    else await button(page, "Back to chat").tap();
  }
  const gate = join(dir, ".hold-code");
  const body = join(dir, ".hold-body");
  await writeFile(gate, "");
  await writeFile(body, "");
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const output = page
    .locator(paragraphs ? ".message.agent .prose" : ".message.agent pre code")
    .last();
  const first = paragraphs ? "Section 0." : "const part0 = 0;";
  try {
    await input.fill(paragraphs ? "Stream paragraphs" : "Stream a sample function");
    if (device === "Paired touch") await button(page, "Send message").tap();
    else await input.press("Enter");
    await expect(output).toContainText(paragraphs ? "Report begins." : "function example()");
    if (device === "Desktop") {
      await expect(page.locator('.thread-name[aria-current="page"] .spin')).toBeVisible();
      await input.pressSequentially("warm");
      await input.clear();
    }
    await input.evaluate((field) => {
      field.addEventListener("input", (event) => {
        requestAnimationFrame(() => performance.measure("typing", { start: event.timeStamp }));
      });
    });
    await input.pressSequentially("Keep ");
    await expect(output).not.toContainText(first);
    await rm(body);
    await expect(output).toContainText(first);
    await expect(input).toHaveValue("Keep ");
    await input.pressSequentially("this draft");
    await expect(output).toContainText(paragraphs ? "Section 31." : "const part31 = 31;");
    expect(await page.locator(".message").count()).toBeLessThan(80);
    await expect(output.locator(".hljs-keyword")).toHaveCount(0);
    await expect(input).toHaveValue("Keep this draft");
    const samples = await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      return performance.getEntriesByName("typing").map(({ duration }) => duration);
    });
    expect(samples).toHaveLength("Keep this draft".length);
    expect(samples.every((ms) => Number.isFinite(ms) && ms >= 0)).toBe(true);
    const worst = Math.max(...samples);
    console.log(
      device,
      paragraphs ? "Paragraphs" : "Tokens",
      "longest input to next frame",
      worst.toFixed(1),
      "ms",
    );
    expect(worst).toBeLessThanOrEqual(100);
  } finally {
    await rm(body, { force: true });
    await rm(gate, { force: true });
  }
  if (!paragraphs) await expect(output.locator(".hljs-keyword").first()).toHaveText("function");
  await expect(page.getByText("Finished streaming.")).toBeInViewport();
  await expect(input).toHaveValue("Keep this draft");
}

test.describe("paired phone", () => {
  test.use({ ignoreHTTPSErrors: true });

  test("prompt history pages past agent output and stays private until edited", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const reads: boolean[] = [];
    await phone.routeWebSocket("**/client", (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        const command = JSON.parse(String(message)).command;
        if (command?.type === "loadHistory") reads.push(command.all);
        server.send(message);
      });
    });
    const { desktop } = await pairPhone(phone);

    const threadId = await seed(desktop, workspace.dir, true);
    await desktop.evaluate(
      (threadId) =>
        window.tuki.remote.request({
          type: "thread",
          threadId,
          action: { type: "selectThread" },
        }),
      threadId,
    );
    await button(phone, "Threads").tap();
    await phone.getByRole("button", { name: /Field logs/ }).tap();
    await expect(phone.getByText("Field log 9999", { exact: true })).toBeInViewport();
    const box = phone.getByRole("textbox", { name: "Message", exact: true });
    const other = desktop.getByRole("textbox", { name: "Message", exact: true });
    await box.fill("first\nsecond");
    await box.press("ArrowUp");
    expect(await box.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBeLessThan(6);
    await expect(box).toHaveValue("first\nsecond");
    await expect(other).toHaveValue("first\nsecond");
    await box.selectText();
    await box.press("Backspace");
    await expect(other).toHaveValue("");
    await box.press("ArrowUp");
    await expect(box).toHaveValue("first\nsecond");
    await box.press("ArrowUp");
    await expect(box).toHaveValue("Field log 9898");
    expect(reads).toEqual([false]);
    await box.press("ArrowUp");
    await expect(box).toHaveValue("Field log 9896");
    await box.press("ArrowDown");
    await expect(box).toHaveValue("Field log 9898");
    await expect(other).toHaveValue("");
    await box.press("End");
    await box.press("!");
    await box.press("ArrowUp");
    await expect(box).toHaveValue("Field log 9898!");
    await expect(other).toHaveValue("Field log 9898!");
    await box.selectText();
    await box.press("Backspace");
    await expect(other).toHaveValue("");
    await box.press("ArrowUp");
    await expect(box).toHaveValue("Field log 9898!");
    await box.press("ArrowDown");
    await expect(box).toHaveValue("");
    await box.press("ArrowUp");
    await button(phone, "Send message").tap();
    await expect(desktop.getByText("Received: Field log 9898!")).toBeVisible();
  });
  test("Share and Find wait for one complete conversation on a slow connection", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const loads: unknown[] = [];
    const delayed: Array<() => void> = [];
    let hold = false;
    await phone.routeWebSocket("**/client", (socket) => {
      const host = socket.connectToServer();
      socket.onMessage((message) => {
        const { command } = JSON.parse(String(message));
        if (command?.type === "loadHistory") loads.push(command);
        host.send(message);
      });
      host.onMessage((message) => {
        if (hold) delayed.push(() => socket.send(message));
        else socket.send(message);
      });
    });
    const { desktop } = await pairPhone(phone);

    const threadId = await seed(desktop, workspace.dir);
    await button(phone, "Threads").tap();
    await phone.getByRole("button", { name: /Field logs/ }).tap();
    const earlier = button(phone, "Load earlier messages");
    const share = button(phone, "Share conversation");
    const find = button(phone, "Find in thread");
    const search = phone.getByRole("searchbox", { name: "Find in thread" });
    const status = phone.getByRole("status", { name: "Conversation history" });
    let downloads = 0;
    phone.on("download", () => downloads++);
    for (const first of [earlier, share, find]) {
      await expect(phone.getByText("Field log 9999")).toBeInViewport();
      if (first === earlier)
        await phone.locator(".transcript-scroll").evaluate((el) => el.scrollTo(0, 0));
      else await button(phone, "Thread options").tap();
      hold = true;
      await first.tap();
      if (first === earlier) await button(phone, "Thread options").tap();
      await expect(status).toHaveText("Loading earlier messages\u2026");
      await expect(status).toBeInViewport();
      for (const action of [share, find]) {
        await expect(action).toBeDisabled();
        await action.tap({ force: true });
      }
      await expect.poll(() => delayed.length).toBeGreaterThan(0);
      await expect(search).toHaveCount(0);
      expect(downloads).toBe(first === find ? 1 : 0);
      const download = first === share ? phone.waitForEvent("download") : undefined;
      hold = false;
      for (const deliver of delayed.splice(0)) deliver();
      if (download) {
        const file = await download;
        const markdown = await readFile(await file.path(), "utf8");
        expect(markdown).toContain("Field log 0");
        expect(markdown).toContain("Field log 9999");
      }
      if (first !== find) {
        await expect(share).toBeEnabled();
        await expect(search).toHaveCount(0);
      } else {
        await search.fill("Sample:");
        await expect(phone.locator(".thread-find output")).toHaveText("1 of 2");
      }
      await expect(status).toBeHidden();
      await expect(phone.getByText(/History changed/)).toHaveCount(0);
      expect(loads.splice(0)).toEqual([
        { type: "loadHistory", threadId, before: 9900, all: first !== earlier },
      ]);
      expect(downloads).toBe(first === earlier ? 0 : 1);
      if (first !== find) await phone.reload();
    }
  });

  test("reconnect restores the visible message and offset on older pages", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 320, height: 720 });
    let disconnect: () => Promise<void>;
    let offline = false;
    let holdPage = false;
    let deliver: (() => void) | undefined;
    const pages: number[] = [];
    const reads: boolean[] = [];
    await phone.routeWebSocket("**/client", (socket) => {
      if (offline) return void socket.close();
      const server = socket.connectToServer();
      disconnect = async () => {
        pages.length = reads.length = 0;
        await Promise.all([server.close(), socket.close()]);
      };
      socket.onMessage((message) => {
        const command = JSON.parse(String(message)).command;
        if (command?.type === "loadHistory") reads.push(command.all);
        server.send(message);
      });
      server.onMessage((message) => {
        const entries = JSON.parse(String(message)).view?.entries;
        if (entries) {
          pages.push(entries.changed.length);
          if (holdPage && entries.length > 100) {
            deliver = () => socket.send(message);
            return;
          }
        }
        socket.send(message);
      });
    });
    const { desktop } = await pairPhone(phone);

    const id = await seed(desktop, workspace.dir);
    await button(phone, "Threads").tap();
    await phone.getByRole("button", { name: /Field logs/ }).tap();
    const latest = phone.getByText("Field log 9999", { exact: true });
    await expect(latest).toBeInViewport();
    const scroll = phone.locator(".transcript-scroll");
    const place = () =>
      scroll.evaluate((el) => {
        const top = el.getBoundingClientRect().top;
        const row = [...el.querySelectorAll<HTMLElement>(".message")].find(
          (node) => node.getBoundingClientRect().bottom > top,
        );
        return row && [row.dataset.position, Math.round(row.getBoundingClientRect().top - top)];
      });
    const prepend = async () => {
      await scroll.evaluate((el) => el.scrollTo(0, 0));
      await button(phone, "Load earlier messages").tap();
      await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    };
    const read = async (position: number) => {
      const message = scroll.locator('[data-position="' + position + '"]');
      await message.evaluate((node) => {
        node.scrollIntoView({ block: "start" });
        node.closest(".transcript-scroll")!.scrollBy(0, 25);
      });
      await expect.poll(place).toEqual([String(position), -25]);
    };
    await prepend();
    await read(9900);
    await disconnect!();
    await expect.poll(() => pages).toEqual([100]);
    await expect(phone.getByText(/Disconnected.*Reconnecting/)).toHaveCount(0);
    await expect.poll(place).toEqual(["9900", -25]);
    expect(reads).toEqual([]);
    await button(phone, "Thread options").tap();
    await disconnect!();
    await expect.poll(() => pages).toEqual([100]);
    await expect(phone.getByText(/Disconnected.*Reconnecting/)).toHaveCount(0);
    await button(phone, "Back to chat").tap();
    await expect.poll(place).toEqual(["9900", -25]);
    expect(reads).toEqual([]);
    await prepend();
    await scroll.evaluate((el) => el.scrollTo(0, 1000));
    await read(9812);
    await disconnect!();
    await expect.poll(() => pages[0]).toBe(100);
    await expect(phone.getByText(/Disconnected.*Reconnecting/)).toHaveCount(0);
    await expect.poll(place).toEqual(["9812", -25]);
    expect(pages).toEqual([100, 100]);
    expect(reads).toEqual([false]);
    await desktop.evaluate(
      (threadId) =>
        window.tuki.remote.request({
          type: "thread",
          threadId,
          action: { type: "selectThread" },
        }),
      id,
    );
    await expect(desktop.getByText("Field log 9999", { exact: true })).toBeInViewport();
    await scroll.evaluate((el) => el.scrollTo(0, 0));
    await read(9800);
    offline = true;
    await disconnect!();
    const input = desktop.getByRole("textbox", { name: "Message", exact: true });
    await input.fill("Another log");
    await input.press("Enter");
    const reply = "Received: Another log";
    await expect(desktop.getByText(reply)).toBeInViewport();
    offline = false;
    await expect.poll(() => pages).toEqual([100, 100, 100]);
    await expect.poll(place).toEqual(["9800", -25]);
    expect(reads).toEqual([false, false]);
    await button(phone, "Thread options").tap();
    await disconnect!();
    await expect.poll(() => pages).toEqual([100, 100, 100]);
    await expect(phone.getByText(/Disconnected.*Reconnecting/)).toHaveCount(0);
    await button(phone, "Back to chat").tap();
    await expect.poll(place).toEqual(["9800", -25]);
    await scroll.evaluate((el) => el.scrollTo(0, 1000));
    await read(9714);
    holdPage = true;
    await disconnect!();
    await expect.poll(() => pages).toEqual([100, 100]);
    await expect(phone.getByText("Restoring your place…")).toBeVisible();
    const draft = phone.getByRole("textbox", { name: "Message", exact: true });
    await draft.fill("Keep these notes");
    await button(phone, "Jump to latest").tap();
    await expect(phone.getByText(reply)).toBeInViewport();
    holdPage = false;
    deliver!();
    await expect(phone.getByText("Restoring your place…")).toHaveCount(0);
    await expect(draft).toHaveValue("Keep these notes");
    await expect(phone.getByText(reply)).toBeInViewport();
    await button(phone, "Thread options").tap();
    await button(phone, "Find in thread").tap();
    await button(phone, "Close search").tap();
    await scroll.evaluate((el) => el.scrollTo(0, 44000));
    await expect.poll(async () => Number((await place())?.[0])).toBeLessThan(1000);
    const deep = await place();
    await disconnect!();
    const back = button(phone, "Load history and return to my place");
    await expect(back).toBeVisible();
    expect(pages).toEqual([100]);
    expect(reads).toEqual([]);
    holdPage = true;
    await back.tap();
    await expect(back).toHaveCount(0);
    await expect.poll(() => pages.length).toBe(2);
    holdPage = false;
    deliver!();
    await expect.poll(place).toEqual(deep);
    await expect(back).toHaveCount(0);
    expect(reads).toEqual([true]);
    await button(phone, "Jump to latest").tap();
    await expect(phone.getByText(reply)).toBeInViewport();
    await disconnect!();
    await expect.poll(() => pages).toEqual([100]);
    await expect(phone.getByText(reply)).toBeInViewport();
    expect(reads).toEqual([]);
    await expect(draft).toHaveValue("Keep these notes");
    await expect(input).toHaveValue("Keep these notes");
  });

  test("loads pages without losing the reader and finds messages outside the window", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await seed(desktop, workspace.dir);
    await button(phone, "Threads").tap();
    const logs = phone.getByRole("button", { name: /Field logs/ });
    await expect(logs).toBeVisible();
    const start = performance.now();
    await logs.tap();
    const latest = phone.getByText("Field log 9999", { exact: true });
    await expect(latest).toBeInViewport();
    const rendered = await phone.locator(".message").count();
    console.log(
      "Paired touch",
      Math.round(performance.now() - start),
      "ms until latest row visible,",
      rendered,
      "mounted messages",
    );
    expect(rendered).toBeLessThan(80);
    const top = () =>
      phone.locator(".transcript-scroll").evaluate((element) => element.scrollTo(0, 0));
    await top();
    const first = phone.getByText("Field log 9900", { exact: true });
    await expect(first).toBeInViewport();
    await button(phone, "Load earlier messages").tap();
    await expect(button(phone, "Load earlier messages")).toHaveCount(0);
    await expect(first).toBeInViewport();
    // Touch scrolling can defer the offset adjustment after a prepend.
    // Verify the reader stays on the same entry once the offset is committed.
    await expect
      .poll(() => phone.locator(".transcript-scroll").evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await expect(first).toBeInViewport();
    await top();
    await expect(phone.getByText("Field log 9800", { exact: true })).toBeInViewport();
    await button(phone, "Thread options").tap();
    await button(phone, "Find in thread").tap();
    const search = phone.getByRole("searchbox", { name: "Find in thread" });
    await search.fill("Sample:");
    await expect(phone.locator(".thread-find output")).toHaveText("1 of 2");
    await expect(phone.locator('[data-search-match="true"][data-position="10"]')).toBeInViewport();
    await button(phone, "Next match").tap();
    await expect(
      phone.locator('[data-search-match="true"][data-position="5001"]'),
    ).toBeInViewport();
    await button(phone, "Close search").tap();
    await top();
    const oldest = phone.getByText("Field log 0", { exact: true });
    await expect(oldest).toBeInViewport();
    const { gaps, peak } = await phone.locator(".transcript-scroll").evaluate(async (scroll) => {
      const gaps: number[] = [];
      let peak = 0;
      let previous = await new Promise<number>(requestAnimationFrame);
      for (let i = 0; i < 30; i++) {
        scroll.scrollBy(0, 72);
        const now = await new Promise<number>(requestAnimationFrame);
        gaps.push(now - previous);
        previous = now;
        peak = Math.max(peak, scroll.querySelectorAll(".transcript-row").length);
      }
      return { gaps, peak };
    });
    await expect(oldest).not.toBeInViewport();
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(80);
    expect(gaps).toHaveLength(30);
    expect(gaps.every((gap) => Number.isFinite(gap) && gap > 0)).toBe(true);
    gaps.sort((a, b) => a - b);
    const median = (gaps[14]! + gaps[15]!) / 2;
    console.log(
      "Paired touch scroll ms (median, p95, worst)",
      median.toFixed(1),
      gaps[28]!.toFixed(1),
      gaps[29]!.toFixed(1),
      "peak rows",
      peak,
    );
    // Allow for the browser rounding 60 Hz timestamps to tenths of a millisecond.
    expect(Number(median.toFixed(1))).toBeLessThanOrEqual(16.7);
    await phone.reload();
    await expect(latest).toBeInViewport();
    await top();
    await expect(first).toBeInViewport();
    await expect(button(phone, "Load earlier messages")).toBeVisible();
    // Measure streaming with the entire history resident after a search.
    await button(phone, "Thread options").tap();
    await button(phone, "Find in thread").tap();
    await expect(search).toBeVisible();
    await button(phone, "Close search").tap();
    await top();
    await expect(oldest).toBeInViewport();
    await button(phone, "Jump to latest").tap();
    await expect(latest).toBeInViewport();
    await typeWhileStreaming(phone, workspace.dir, "Paired touch");
    await phone.locator(".composer input[type=file]").setInputFiles({
      name: "note.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Notes"),
    });
    await expect(phone.getByRole("button", { name: /Remove.*note.txt/ })).toBeVisible();
    await expect
      .poll(() =>
        phone
          .locator(".transcript-scroll")
          .evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
      )
      .toBeLessThan(2);
    await button(phone, "Send message").tap();
    await expect(phone.getByText("Received: Keep this draft")).toBeInViewport();
  });
});

test.describe("Thread search", () => {
  test.use({ ignoreHTTPSErrors: true });
  test("archived search opens an older side-chat message in another project on desktop and phone", async ({
    workspace,
    context,
    pairPhone,
  }, testInfo) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    const project = join(workspace.dir, "Atlas");
    async function captureSearch(page: Page, name: string) {
      const path = testInfo.outputPath(name + ".png");
      await page.locator(page === phone ? ".phone-search" : ".palette").screenshot({ path });
      await testInfo.attach(name, { path, contentType: "image/png" });
    }
    await mkdir(project);
    const parent = crypto.randomUUID();
    const side = crypto.randomUUID();
    await desktop.evaluate(
      async ({ project, parent, side }) => {
        for (const id of [parent, side]) {
          const thread = {
            id,
            workspace: project,
            provider: "claude",
            updated: Date.now(),
            title: id === side ? "Trail notes" : "Atlas index",
            ...(id === side ? { archived: true, sideChat: true, parentId: parent } : {}),
          };
          const entries = Array.from({ length: id === side ? 10000 : 1 }, (_, position) => ({
            threadId: id,
            position,
            time: thread.updated,
            type: "user",
            text: position === 5001 ? "North ridge trail" : "Field log " + position,
          }));
          await window.tuki.remote.request({
            type: "importThread",
            data: { thread, entries, usage: [] },
          });
        }
      },
      { project, parent, side },
    );
    for (const page of [desktop, phone]) {
      if (page === phone) await button(page, "Threads").tap();
      else await page.keyboard.press("Control+k");
      await page.getByRole("button", { name: "Messages", exact: true }).click();
      const input = page.locator(
        page === phone ? ".phone-search [cmdk-input]" : ".palette [cmdk-input]",
      );
      await input.fill("North ridge");
      await page.getByRole("radio", { name: "All projects" }).check();
      await expect(page.getByText("No matching messages", { exact: true })).toBeVisible();
      await page.getByRole("radio", { name: "Archived" }).check();
      await expect(input).toHaveValue("North ridge");
      const result = page.getByRole("option", { name: /Trail notes.*North ridge/ });
      await expect(result).toBeVisible();
      await expect(result).toContainText("Side chat");
      await captureSearch(page, page === phone ? "phone-search" : "desktop-search");
      if (page === phone) {
        await page.setViewportSize({ width: 844, height: 700 });
        await expect(page.locator('.phone[data-split="true"]')).toBeVisible();
        await expect(result).toBeVisible();
        await captureSearch(page, "split-search");
        await page.setViewportSize({ width: 390, height: 780 });
        await button(phone, "Threads").tap();
        await page.getByRole("button", { name: "Messages", exact: true }).tap();
        await input.fill("North ridge");
        await page.getByRole("radio", { name: "Archived" }).check();
        await result.tap();
      } else await input.press("Enter");
      await expect(page.locator('[data-timeline-entry="5001"]')).toBeInViewport();
      await expect(page.getByText("North ridge trail", { exact: true })).toBeInViewport();
      expect(await page.locator(".message").count()).toBeLessThan(80);
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
      if (page === phone) {
        await button(phone, "Jump to latest").tap();
        await expect(phone.getByText("Field log 9999", { exact: true })).toBeInViewport();
      }
    }
  });
});

test("project messages open the precise result in another thread", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const target = await seed(desktop, workspace.dir);
  // The destination may have a saved panel covering the entire compact window.
  await web.evaluate((id) => {
    sessionStorage.setItem(
      "panelTabs",
      JSON.stringify({ [id]: { tabs: ["details"], active: "details" } }),
    );
  }, target);
  await web.reload();
  await expect(web.getByRole("button", { name: "Open thread sidebar" })).toBeVisible();
  for (const [page, inline] of [
    [desktop, false],
    [web, false],
    [desktop, true],
  ] as const) {
    if (inline) {
      await page.keyboard.press("Control+n");
      await expect(page.locator(".crumb strong")).toHaveText("New thread");
      await page.locator(".shortcuts").getByRole("button", { name: "Search" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    } else await page.keyboard.press("Control+k");
    await page.getByRole("button", { name: "Messages", exact: true }).click();
    const input = page.getByRole("combobox");
    await input.fill("Sample: Field log 10");
    await expect(page.getByRole("option")).toHaveCount(1);
    await input.press("Enter");
    await expect(page.getByText("Sample: Field log 10", { exact: true })).toBeInViewport();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const rendered = await page.locator(".message").count();
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(80);
  }
});

test("Local sends follow attachments and bring a scrolled reader back", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const id = await seed(page, workspace.dir);
  await page.evaluate(
    (threadId) =>
      window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
    id,
  );
  await expect(page.getByText("Field log 9999")).toBeInViewport();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const scroll = page.locator(".transcript-scroll");
  for (const text of ["Reading earlier", "Attached one", "Attached two", "Attached three"]) {
    const reading = text === "Reading earlier";
    const jump = page.getByRole("button", { name: "Jump to latest" });
    if (reading) {
      await scroll.evaluate((el) => el.scrollBy(0, -600));
      await expect(jump).toBeVisible();
    }
    await page
      .locator(".composer input[type=file]")
      .setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("Notes") });
    await expect(page.getByRole("button", { name: /Remove.*note.txt/ })).toBeVisible();
    const gap = () => scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    if (reading) expect(await gap()).toBeGreaterThan(300);
    else await expect.poll(gap).toBeLessThan(2);
    await input.fill(text);
    await input.press("Enter");
    await expect(page.getByText("Received: " + text)).toBeInViewport({ timeout: 4000 });
    await expect(jump).toHaveCount(0);
  }
});

test("A resize that clamps the end keeps following unless the reader scrolls", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  const id = await seed(page, workspace.dir);
  await page.evaluate(
    (threadId) =>
      window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
    id,
  );
  await expect(page.getByText("Field log 9999")).toBeInViewport();
  const scroll = page.locator(".transcript-scroll");
  const jump = page.getByRole("button", { name: "Jump to latest" });
  const gap = () => scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  // Saving an attachment shrinks, grows and shrinks the viewport. Shrink it
  // again in the growing frame, before the browser reports the clamped end.
  // Return the distance from the end when that report arrives.
  const resize = (scrollUp: number) =>
    scroll.evaluate(async (el, scrollUp) => {
      const box = el.parentElement!;
      const settle = async () => {
        for (let i = 0; i < 3; i++) await new Promise((done) => requestAnimationFrame(done));
      };
      box.style.paddingBottom = "36px";
      await settle();
      let distance = 0;
      el.addEventListener(
        "scroll",
        () => (distance = el.scrollHeight - el.clientHeight - el.scrollTop),
        { capture: true, once: true },
      );
      const grown = new ResizeObserver(() => {
        grown.disconnect();
        box.style.paddingBottom = "36px";
        if (scrollUp) el.scrollBy(0, -scrollUp);
      });
      grown.observe(el);
      box.style.paddingBottom = "";
      await settle();
      return distance;
    }, scrollUp);
  expect(await resize(0)).toBeGreaterThan(30);
  expect(await gap()).toBeLessThan(2);
  await expect(jump).toHaveCount(0);
  expect(await resize(600)).toBeGreaterThan(600);
  expect(await gap()).toBeGreaterThan(300);
  await expect(jump).toBeVisible();
});

test("A shorter measured row preserves follow across attachments and appends", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  const id = await seed(page, workspace.dir);
  await page.evaluate(
    (threadId) =>
      window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
    id,
  );
  const latest = page.getByText("Field log 9999");
  await expect(latest).toBeInViewport();
  const scroll = page.locator(".transcript-scroll");
  const jump = button(page, "Jump to latest");
  for (const change of ["attachment", "append", "scroll up"] as const) {
    const { correction, gap } = await scroll.evaluate(async (el, change) => {
      const box = el.parentElement!;
      const list = el.querySelector<HTMLElement>(".transcript")!;
      const message = el.querySelector<HTMLElement>('[data-position="9999"]')!;
      const settle = async () => {
        for (let i = 0; i < 3; i++) await new Promise((done) => requestAnimationFrame(done));
      };
      box.style.paddingBottom = "";
      message.style.paddingBottom = "36px";
      await settle();
      const previous = el.scrollTop;
      let correction = 0;
      // Before the scroll reaches the chat, an attachment can shrink the
      // viewport or two new estimated rows can grow the list.
      el.addEventListener(
        "scroll",
        () => {
          correction = previous - el.scrollTop;
          if (change === "attachment") box.style.paddingBottom = "36px";
          else list.style.height = list.offsetHeight + 192 + "px";
          if (change === "scroll up") el.scrollBy(0, -600);
        },
        { capture: true, once: true },
      );
      message.style.paddingBottom = "";
      await settle();
      return { correction, gap: el.scrollHeight - el.clientHeight - el.scrollTop };
    }, change);
    expect(correction).toBeGreaterThan(30);
    if (change === "scroll up") {
      expect(gap).toBeGreaterThan(300);
      await expect(jump).toBeVisible();
    } else {
      expect(gap).toBeLessThan(2);
      await expect(latest).toBeInViewport();
      await expect(jump).toHaveCount(0);
    }
  }
});

test("Sending from a search result follows the delayed reply", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const id = await seed(page, workspace.dir);
  await page.evaluate(
    (threadId) =>
      window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
    id,
  );
  await expect(page.getByText("Field log 9999")).toBeInViewport();
  await page.locator(".transcript-scroll").evaluate((el) => el.scrollBy(0, -800));
  await expect(page.getByRole("button", { name: "Jump to latest" })).toBeVisible();
  await page.keyboard.press("Control+f");
  const search = page.getByRole("searchbox", { name: "Find in thread" });
  await search.fill("Sample:");
  await expect(page.locator('[data-search-match="true"][data-position="10"]')).toBeInViewport();
  const gate = join(workspace.dir, ".hold-follow-up");
  await writeFile(gate, "");
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  try {
    await input.fill("delayed follow-up");
    await input.press("Enter");
    await expect(page.locator(".message.user").getByText("delayed follow-up")).toBeInViewport();
    await expect(search).toHaveCount(0, { timeout: 3000 });
  } finally {
    await rm(gate);
  }
  await expect(page.getByText("Received: delayed follow-up")).toBeInViewport();
  await expect(page.getByRole("button", { name: "Jump to latest" })).toHaveCount(0);
});

async function populateSidebar(page: Page, dir: string) {
  await page.evaluate(async (dir) => {
    for (let i = 0; i < 300; i++) {
      const thread = {
        id: crypto.randomUUID(),
        title: "Report " + i,
        workspace: dir,
        provider: "claude",
        updated: Date.now(),
      };
      const entries = [
        { threadId: thread.id, position: 0, time: thread.updated, type: "user", text: "Check" },
      ];
      await window.tuki.remote.request({
        type: "importThread",
        data: { thread, entries, usage: [] },
      });
    }
  }, dir);
  // The last replies arrive before their sidebar updates. Wait for every import,
  // the long thread and the one that was open at the start.
  await expect(page.locator(".thread-line")).toHaveCount(302);
}

async function openFieldLogs(page: Page, dir: string) {
  const id = await seed(page, dir);
  await page.evaluate(
    (threadId) =>
      window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
    id,
  );
  await expect(page.getByText("Field log 9999")).toBeInViewport();
}

test("Adding a line to 10,000 messages stays fast with 300 sidebar threads", async ({
  workspace,
}) => {
  test.setTimeout(120000);
  const page = await workspace.open(peer);
  await openFieldLogs(page, workspace.dir);
  const measure = () =>
    page
      .locator(".message.agent .prose")
      .last()
      .evaluate((el) => {
        const times = [];
        for (let i = 0; i < 25; i++) {
          const line = document.createElement("p");
          line.textContent = "Next row";
          const start = performance.now();
          el.append(line);
          void line.offsetHeight;
          times.push(performance.now() - start);
          line.remove();
          void el.clientHeight;
        }
        return times.sort((a, b) => a - b)[12]!;
      });
  const small = await measure();
  await populateSidebar(page, workspace.dir);
  const large = await measure();
  console.log({ small, large });
  expect(large).toBeLessThan(4 + 3 * small);
});

for (const mode of ["Tokens", "Paragraphs"])
  test(
    "Typing during streaming with 10,000 messages and 300 sidebar threads in " + mode,
    async ({ workspace }) => {
      test.setTimeout(120000);
      const page = await workspace.open(peer);
      await openFieldLogs(page, workspace.dir);
      await populateSidebar(page, workspace.dir);
      await expect(page.locator('.thread-name[aria-current="page"]')).toContainText("Field logs");
      await typeWhileStreaming(page, workspace.dir, "Desktop", mode === "Paragraphs");
      await expect(page.locator('.thread-name[aria-current="page"] .spin')).toHaveCount(0);
      await page.getByRole("textbox", { name: "Message", exact: true }).press("Enter");
      await expect(page.getByText("Received: Keep this draft")).toBeInViewport();
    },
  );
