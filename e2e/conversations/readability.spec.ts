import { expect, type Page } from "@playwright/test";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { peer } from "@tuki/testing/paths";
import type { Native } from "@tuki/client/shared/view";
import { button, test } from "../fixtures/phone-browser.ts";

async function seed(page: Page, dir: string, rows: object[]) {
  const id = crypto.randomUUID();
  await page.evaluate(
    async ({ dir, rows, id }) => {
      const thread = {
        id,
        workspace: dir,
        provider: "claude",
        title: "Wetland survey",
        updated: Date.now(),
      };
      const entries = rows.map((row, position) => ({
        threadId: id,
        position,
        time: Date.now() - 86400000,
        ...row,
      }));
      await window.tuki.remote.request({
        type: "importThread",
        data: { thread, entries, usage: [] },
      });
      await window.tuki.remote.request({
        type: "thread",
        threadId: id,
        action: { type: "selectThread" },
      });
    },
    { dir, rows, id },
  );
  await expect(page.locator(".transcript-row").first()).toBeAttached();
  return id;
}
test("a cancelled last command stays in its group after reload", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const work = {
    type: "work",
    owner: "root",
    kind: "tool",
    toolKind: "execute",
    status: "completed",
    attachments: [],
    cancellable: false,
    text: "",
  };
  await seed(page, workspace.dir, [
    { ...work, id: "one", title: "echo river", text: "river" },
    { ...work, id: "two", title: "echo forest", text: "forest" },
    { ...work, id: "three", title: "echo meadow", status: "cancelled", text: "Partial output" },
    { type: "agent", text: "I’ll check the results before updating the guide." },
  ]);
  const group = button(page, "Ran 3 commands · 1 cancelled");
  await expect(group).toBeVisible();
  await page.reload();
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await expect(group.locator("svg.lucide-circle-slash")).toBeVisible();
  await expect(page.locator(".command-group")).toHaveCount(1);
  await expect(page.locator(".tool-title")).toHaveCount(0);
  await expect(page.getByText("I’ll check the results before updating the guide.")).toBeVisible();
  await group.press("Enter");
  await expect(page.locator(".tool-title")).toHaveText([
    "echo river",
    "echo forest",
    "echo meadow",
  ]);
  await page.getByText("echo meadow", { exact: true }).click();
  await expect(page.getByText("cancelled", { exact: true })).toBeVisible();
  await expect(page.getByText("Partial output", { exact: true })).toBeVisible();
});

test("settings links open only the requested page and keep the chat draft", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  await seed(page, workspace.dir, [
    {
      type: "agent",
      text: "[Manage providers](#settings/providers) or Settings → Agent access. [Change default model](#settings/threads). [Invalid](#settings/reset?confirm=1) and `Settings > Lab`.",
    },
    { type: "notice", text: "Enable this agent in Settings > Agent Providers first." },
  ]);
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("Keep this draft");
  await expect(page.getByRole("link", { name: "Invalid" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Lab/ })).toHaveCount(0);
  for (const [name, heading] of [
    ["Manage providers", "Providers & accounts"],
    ["Change default model", "Threads"],
    ["Settings → Agent access", "Permissions"],
    ["Providers & accounts", "Providers & accounts"],
  ] as const) {
    await page.getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(prompt).toHaveValue("Keep this draft");
  }
});
test("Home and Workflows preserve the visible row and the end", async ({ workspace }) => {
  const page = await workspace.open(peer);
  await page.evaluate(() =>
    window.tuki.remote.request({
      type: "preferences",
      changes: { labHome: true, labWorkflows: true },
    }),
  );
  await seed(
    page,
    workspace.dir,
    Array.from({ length: 45 }, (_, i) => ({
      type: i % 2 ? "agent" : "user",
      text:
        "Record " +
        i +
        " " +
        (i % 2
          ? "A **longer** report from the northern lake. ".repeat((i % 5) + 3) +
            "\n\nThe reading was stable.\n\n- Northern brook\n- Garden pond\n- Valley river"
          : "Summarize the readings."),
    })),
  );
  const scroll = page.locator(".transcript-scroll");
  const position = () =>
    scroll.evaluate((e) => {
      const top = e.getBoundingClientRect().top;
      const row = Array.from(e.querySelectorAll<HTMLElement>(".transcript-row")).find(
        (x) => x.getBoundingClientRect().bottom > top,
      );
      return row ? [row.dataset.index, Math.round(row.getBoundingClientRect().top - top)] : null;
    });
  const gap = () => scroll.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop);
  await expect(page.getByText(/Record 44/)).toBeInViewport();
  for (const middle of [true, false]) {
    await scroll.evaluate((e, middle) => (e.scrollTop = middle ? 1800 : e.scrollHeight), middle);
    if (middle) await expect.poll(gap).toBeGreaterThan(500);
    else await expect.poll(gap).toBeLessThan(2);
    for (const name of ["Home", "Workflows"]) {
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      await scroll.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await expect.poll(position).not.toBeNull();
      const before = await position();
      expect(before).not.toBeNull();
      await page.locator(".shortcuts").getByRole("button", { name, exact: true }).click();
      await expect(scroll).toBeHidden();
      await page.getByRole("button", { name: "Back to chat" }).click();
      await expect(scroll).toBeVisible();
      if (middle) await expect.poll(position).toEqual(before);
      else await expect.poll(gap).toBeLessThan(2);
    }
  }
});
const reply =
  "## Results\n\nThe **quick brown** fox crossed a `blue` bridge by the [east](src/units.js) bank.\n\n> [!NOTE]\n> *Sample only.* Press <kbd>F</kbd> for H<sub>2</sub>O.\n\n<details><summary>Survey notes</summary>Shallow water</details>\n\n```diff\n-Depth: 2 m\n+Depth: 3 m\n```\n\n```mermaid\nflowchart LR\n  A[Survey] --> B[Review] --> C[Publish]\n```";
test("read formatted replies with automatic diagrams and unobtrusive actions", async ({
  workspace,
  page: web,
}) => {
  const page = await workspace.open(peer);
  const id = await seed(page, workspace.dir, [{ type: "agent", text: reply }]);
  await web.evaluate(
    (threadId) =>
      window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
    id,
  );
  await web.setViewportSize({ width: 390, height: 780 });
  for (const view of [page, web]) {
    const prose = view.locator(".prose");
    await expect(prose.locator("h2")).toHaveText("Results");
    await view.evaluate(() => document.fonts.ready.then(() => {}));

    await expect(prose.locator("kbd")).toHaveText("F");
    await expect(prose.locator("sub")).toHaveText("2");
    await prose.locator("summary").click();
    await expect(prose.getByText("Shallow water")).toBeVisible();
    await expect(prose.locator("blockquote")).not.toContainText("[!NOTE]");
    await expect
      .poll(() =>
        prose
          .getByRole("img", { name: "Mermaid diagram" })
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);
    const diff = prose.locator(".code-block").first();
    const actions = diff.locator(".code-actions");
    await view.mouse.move(0, 0);
    await expect(prose.locator(".code-header")).toHaveCount(0);
    await expect(actions).toHaveCSS("opacity", "0");
    const size = await diff.locator("pre").boundingBox();
    await diff.hover();
    await expect(actions).toHaveCSS("opacity", "1");
    expect(await diff.locator("pre").boundingBox()).toEqual(size);
    await view.mouse.move(0, 0);
    await diff.locator("pre").focus();
    await view.keyboard.press("Tab");
    await expect(actions.getByRole("button", { name: "Copy" })).toBeFocused();
    await expect(actions).toHaveCSS("opacity", "1");
    const diagram = prose.locator(".code-block").last();
    await expect(diagram.locator("pre")).toBeHidden();
    await diagram.hover();

    await diagram.getByRole("button", { name: "Expand diagram" }).click();
    const expanded = view.getByRole("dialog", { name: "Mermaid diagram" });
    await expect(expanded.getByRole("img")).toHaveAttribute(
      "src",
      (await diagram.locator("img").getAttribute("src")) ?? "",
    );
    await expanded.getByRole("button", { name: "Zoom in" }).click();
    await expect(expanded.getByRole("button", { name: "Reset zoom" })).toHaveText("125%");
    await view.keyboard.press("Escape");
    await expect(expanded).toHaveCount(0);
    await expect(diagram.getByRole("button", { name: "Expand diagram" })).toBeFocused();
    await mockClipboard(view);
    await diagram.getByRole("button", { name: "Copy" }).click();
    await expect(view.locator("body")).toHaveAttribute(
      "data-copied",
      "flowchart LR\n  A[Survey] --> B[Review] --> C[Publish]\n",
    );
    await diagram.getByRole("button", { name: "Show source" }).click();
    await expect(diagram.locator("pre")).toContainText("A[Survey]");
    await expect(diagram.locator("img")).toBeHidden();
    await diagram.hover();
    await diagram.getByRole("button", { name: "Show diagram" }).click();
    await expect(diagram.locator("img")).toBeVisible();
    await expect(prose.locator(".hljs-deletion")).toHaveText("-Depth: 2 m");
    await expect(prose.locator("em")).toHaveCSS("font-style", "italic");

    await prose.locator("summary").click();
    await expect(prose.locator("details")).toHaveJSProperty("open", false);
    await view.keyboard.press("Control+f");
    await view.getByRole("searchbox").fill("flowchart LR");
    await expect(diagram.locator("pre")).toBeVisible();
    await expect(diagram.locator("img")).toBeHidden();
    await view.getByRole("searchbox").fill("-->");
    await expect(view.locator(".thread-find output")).toHaveText("1 of 2");
    await diagram.hover();
    await diagram.getByRole("button", { name: "Show diagram" }).click();
    await expect(diagram.locator("pre")).toBeHidden();
    await view.getByRole("button", { name: "Next match" }).click();
    await expect(view.locator(".thread-find output")).toHaveText("2 of 2");
    await expect(diagram.locator("pre")).toBeVisible();
    await view.getByRole("searchbox").fill("Shallow water");
    await expect(diagram.locator("img")).toBeVisible();
    await expect(prose.locator("details")).toHaveJSProperty("open", true);
    await expect(prose.getByText("Shallow water")).toBeInViewport();
    for (const q of ["The quick brown fox", "a blue bridge", "the east bank"]) {
      await view.getByRole("searchbox").fill(q);
      await expect(view.locator(".thread-find output")).toHaveText("1 of 1");
      await expect
        .poll(() => view.evaluate(() => [...CSS.highlights.get("thread-match")!][0]?.toString()))
        .toBe(q);
    }
    await view.keyboard.press("Escape");
  }
});

test("large charts can be read at full size and fitted back into the viewer", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  await page.setViewportSize({ width: 960, height: 740 });
  const flow =
    "flowchart LR\n" +
    Array.from({ length: 120 }, (_, i) => "A" + i + "[Step " + i + "]").join("-->");
  const gantt =
    "gantt\n title Schedule\n dateFormat YYYY-MM-DD\n" +
    Array.from({ length: 24 }, (_, i) => "Stage " + i + " :2026-01-01, " + (i + 1) + "d").join(
      "\n",
    );
  for (const source of [flow, gantt]) {
    await seed(page, workspace.dir, [{ type: "agent", text: "~~~mermaid\n" + source + "\n~~~" }]);
    const image = page.getByRole("img", { name: "Mermaid diagram" });
    await expect(image).toBeVisible();
    await image.hover();
    await page.getByLabel("Expand diagram").click();
    const viewer = page.getByRole("dialog", { name: "Mermaid diagram" });
    const pan = viewer.getByRole("region");
    const size = () => viewer.getByRole("img").evaluate((img) => img.getBoundingClientRect().width);
    const initial = await size();
    expect(initial).toBeGreaterThan(800);
    await viewer.getByLabel("Zoom in").click();
    await expect.poll(size).toBeGreaterThan(initial);
    await pan.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => pan.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await viewer.getByText("Fit to window").click();
    await expect(viewer.getByLabel("Zoom out")).toBeDisabled();
    await expect.poll(() => pan.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await viewer.getByLabel("Close diagram").click();
    await expect(viewer).toHaveCount(0);
  }
});
test("a folded diagram stays idle and opens as an isolated image", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const requests: string[] = [];
  await page.route("https://survey.invalid/**", (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  const source =
    'flowchart LR\n  A[Survey] --> B[Review]\n  click A "https://survey.invalid/destination"';
  await seed(page, workspace.dir, [
    {
      type: "agent",
      text:
        "<details><summary>Process</summary>\n\n~~~mermaid\n" +
        source +
        "\n~~~\n\n</details>\n\n~~~text\n" +
        "Reading ".repeat(60) +
        "last line\n~~~",
    },
  ]);
  const details = page.locator(".prose details");
  const pre = page.locator(".prose > .code-block pre");
  await pre.hover();
  await pre.evaluate((box) => {
    box.scrollLeft = box.scrollWidth;
  });
  await expect.poll(() => pre.evaluate((box) => box.scrollLeft)).toBeGreaterThan(0);
  const copy = page.locator(".prose > .code-block").getByRole("button", { name: "Copy" });
  await mockClipboard(page);
  await copy.click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", /last line\n$/);
  await expect(details.locator(".diagram-pending")).toBeAttached();
  await expect(details.locator("img")).toHaveCount(0);
  await details.locator("summary").click();
  const image = details.getByRole("img", { name: "Mermaid diagram" });
  await expect(image).toHaveAttribute("src", /^data:image\/svg\+xml/);
  await expect(details.locator("svg:not(button svg),a,iframe,script")).toHaveCount(0);
  await image.click();
  expect(requests).toEqual([]);
});
test("formatted replies keep the final list separate from earlier items", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const text =
    "1. Check the bank\n\n<details><summary>Notes</summary>Low tide</details>\n\n1. Press <kbd>F</kbd> to **review**";
  await seed(page, workspace.dir, [{ type: "agent", text }]);
  await expect(page.locator(".prose summary", { hasText: "Notes" })).toBeVisible();
  await expect(page.getByText("Reply actions", { exact: true })).toBeVisible();
  await button(page, "Choose suggestions").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".reply-choice")).toHaveCount(1);
  await expect(dialog.locator("kbd")).toHaveText("F");
  await expect(dialog.locator("strong")).toHaveText("review");
  await expect(dialog).not.toContainText("Check the bank");
});

test("Find visits the same phrase in formatted text and a closed note", async ({ workspace }) => {
  const page = await workspace.open(peer);
  await seed(page, workspace.dir, [
    {
      type: "agent",
      text:
        "x".repeat(2034) +
        " Read the **blue** map\n\n<details><summary>Survey</summary>Read the blue map</details>",
    },
  ]);
  const note = page.locator(".prose details");
  await expect(note).toHaveJSProperty("open", false);
  await page.keyboard.press("Control+f");
  const find = page.getByRole("searchbox");
  await find.fill("Read the blue map");
  await expect(page.locator(".thread-find output")).toHaveText("1 of 2");
  const highlight = () =>
    page.evaluate(() => [...CSS.highlights.get("thread-match")!][0]?.toString());
  await expect.poll(highlight).toBe("Read the blue map");
  await expect(note).toHaveJSProperty("open", false);
  await find.press("Enter");
  await expect(page.locator(".thread-find output")).toHaveText("2 of 2");
  await expect(note).toHaveJSProperty("open", true);
  await expect.poll(highlight).toBe("Read the blue map");
});

test.describe("reading on a paired phone", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 390, height: 780 } });
  test("sequential tools share a summary and reveal each command once", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    const work = {
      type: "work",
      owner: "root",
      kind: "tool",
      status: "completed",
      attachments: [],
      cancellable: false,
      text: "",
    };
    await seed(desktop, workspace.dir, [
      { ...work, id: "read", toolKind: "read", title: "Read survey" },
      { ...work, id: "run", title: "Run check", terminalId: "check", text: "Terminal check" },
      { ...work, id: "find", toolKind: "search", title: "Find rivers" },
      { ...work, id: "edit", toolKind: "edit", title: "Edit map" },
      { type: "agent", text: "The map is ready." },
      {
        ...work,
        id: "check",
        kind: "terminal",
        title: "test map",
        status: "Exit code 0",
        text: "Map passed",
      },
      { ...work, id: "verify", title: "Verify labels" },
      { ...work, id: "build", title: "Build map", status: "failed" },
    ]);
    await phone.setViewportSize({ width: 320, height: 740 });
    await button(phone, "Threads").tap();
    await phone.getByRole("button", { name: /Wetland survey/ }).tap();
    const group = (page: Page) => button(page, "1 read · 1 search · 1 command · 1 file edit");
    for (const viewer of [desktop, phone]) {
      await expect(group(viewer)).toHaveAttribute("aria-expanded", "false");
      await expect(button(viewer, "Ran 2 commands · 1 failed")).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await expect(viewer.locator(".tool-title")).toHaveCount(0);
      await expect(viewer.getByText("The map is ready.")).toBeVisible();
      const lines = await group(viewer).evaluate((button) => {
        const label = Array.from(button.childNodes).find(
          (node) => node.nodeType === Node.TEXT_NODE,
        )!;
        const range = document.createRange();
        return Array.from(label.textContent!.matchAll(/\d+[^·]*\w/g), (match) => {
          range.setStart(label, match.index);
          range.setEnd(label, match.index + match[0].length);
          return range.getClientRects().length;
        });
      });
      expect(lines).toEqual([1, 1, 1, 1]);
    }
    await button(desktop, "Open thread sidebar").click();
    await group(desktop).press("Enter");
    await expect(group(phone)).toHaveAttribute("aria-expanded", "false");
    await group(phone).tap();
    for (const viewer of [desktop, phone]) {
      await button(viewer, "Ran 2 commands · 1 failed").click();
      await expect(viewer.locator(".tool-title")).toHaveText([
        "Read survey",
        "test map",
        "Find rivers",
        "Edit map",
        "Verify labels",
        "Build map",
      ]);
      await viewer.getByText("test map", { exact: true }).click();
      await expect(viewer.getByText("Map passed", { exact: true })).toBeVisible();
      const chat = viewer.locator(".transcript-scroll");
      expect(await chat.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      await group(viewer).click();
      await expect(viewer.locator(".tool-title")).toHaveText(["Verify labels", "Build map"]);
    }
  });
  test("settings links stay inert on a paired phone", async ({ workspace, context, pairPhone }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await seed(desktop, workspace.dir, [
      {
        type: "agent",
        text: "[View permissions](#settings/permissions) or Settings > Providers.",
      },
    ]);
    await button(phone, "Threads").tap();
    await phone.getByRole("button", { name: /Wetland survey/ }).tap();
    await expect(phone.locator(".prose")).toContainText(
      "View permissions or Settings > Providers.",
    );
    await expect(phone.locator(".prose a")).toHaveCount(0);
  });
  test("tap to reveal code actions without reserving a column", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await seed(desktop, workspace.dir, [{ type: "agent", text: reply }]);
    await button(phone, "Threads").tap();
    await phone.getByRole("button", { name: /Wetland survey/ }).tap();
    const diagram = phone.getByRole("img", { name: "Mermaid diagram" });
    await expect(diagram).toBeVisible();
    const actions = phone.locator(".code-actions").last();
    await expect(actions).toHaveCSS("opacity", "0");
    const toggle = actions.getByRole("button", { name: "Show source" });
    const target = (await toggle.boundingBox())!;
    expect(target.width).toBeGreaterThanOrEqual(44);
    // The revealing tap must not also activate the newly visible button.
    await phone.touchscreen.tap(target.x + target.width / 2, target.y + target.height / 2);
    await expect(actions).toHaveCSS("opacity", "1");
    await expect(diagram).toBeVisible();
    await toggle.tap();
    await expect(phone.locator(".code-block pre").last()).toBeVisible();
    await expect(phone.locator(".code-block pre").last()).toContainText("flowchart LR");
    await phone.getByText("Results", { exact: true }).tap();
    await expect(actions).toHaveCSS("opacity", "0");
  });
  test("Find highlights inline phrases around a read-only file link and ignores separate bullets", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await seed(desktop, workspace.dir, [
      {
        type: "agent",
        text: "**rain**bow on the [east](src/units.js) bank\n\n- rain\n- bow\n\n<details><summary>rain</summary>bow</details>",
      },
    ]);
    await button(phone, "Threads").tap();
    await phone.getByRole("button", { name: /Wetland survey/ }).tap();
    const prose = phone.locator(".prose");
    await expect(prose).toContainText("(src/units.js)");
    await button(phone, "Thread options").tap();
    await button(phone, "Find in thread").tap();
    const find = phone.getByRole("searchbox", { name: "Find in thread" });
    for (const phrase of ["rainbow", "the east bank"]) {
      await find.fill(phrase);
      await expect(phone.locator(".thread-find output")).toHaveText("1 of 1");
      await expect
        .poll(() =>
          phone.evaluate(() =>
            Array.from(CSS.highlights.get("thread-match") ?? [], (r) => r.toString()).join(""),
          ),
        )
        .toBe(phrase);
      await expect(prose.locator("strong")).toHaveText("rain");
      await expect(prose.locator("details")).toHaveJSProperty("open", false);
      await expect(prose).toContainText("(src/units.js)");
    }
  });
});

test("Find skips generated labels and keeps word boundaries", async ({ workspace }) => {
  const page = await workspace.open(peer);
  await seed(page, workspace.dir, [
    {
      type: "agent",
      text: "rain![](plot.png)bow\n\n**Im**age\n\n**rain**bow\n\nrain\\\nbow\n\nrain  \nbow\n\nrain[^survey]bow\n\n```mermaid\nunknown diagram\n```\n\n**sou**rce\n\n[^survey]: **Foot**notes for site **1**",
    },
  ]);
  const prose = page.locator(".prose");
  await expect(prose.getByRole("link", { name: "Image", exact: true })).toBeVisible();
  await expect(prose.locator("br")).toHaveCount(2);
  await expect(prose.locator("sup")).toHaveCount(1);
  await expect(prose.getByRole("status")).toContainText("The source is below");
  await page.keyboard.press("Control+f");
  const find = page.getByRole("searchbox");
  for (const phrase of ["Image", "rainbow", "Footnotes", "1", "source"]) {
    await find.fill(phrase);
    await expect(page.locator(".thread-find output")).toHaveText("1 of 1");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const range = [...(CSS.highlights.get("thread-match") ?? [])][0] as Range | undefined;
          return [range?.toString(), range?.startContainer.parentElement?.tagName];
        }),
      )
      .toEqual([phrase, "STRONG"]);
  }
});

test("Find reaches prose after a callout and distinguishes image labels from paths", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  const text =
    "> [!NOTE]\n> Survey\n\n**Note**: Survey\n\n**rain**bow\n\n![**map**.ts](lib/map.ts)\n\n[^unused]: **rain**bow";
  await seed(page, workspace.dir, [{ type: "agent", text }]);
  await page.keyboard.press("Control+f");
  const find = page.getByRole("searchbox");
  const count = page.locator(".thread-find output");
  const highlight = () =>
    page.evaluate(() => {
      const range = [...(CSS.highlights.get("thread-match") ?? [])][0] as Range | undefined;
      return [range?.toString(), range?.startContainer.parentElement?.tagName, range?.startOffset];
    });
  await find.fill("Note: Survey");
  await expect(count).toHaveText("1 of 2");
  await expect.poll(highlight).toEqual(["Note: Survey", "P", 0]);
  await find.press("Enter");
  await expect.poll(highlight).toEqual(["Note: Survey", "STRONG", 0]);
  await find.fill("rainbow");
  await expect(count).toHaveText("1 of 1");
  await expect.poll(highlight).toEqual(["rainbow", "STRONG", 0]);
  await find.fill("map.ts");
  await expect(count).toHaveText("1 of 2");
  await expect.poll(highlight).toEqual(["map.ts", "A", 0]);
  await find.press("Enter");
  await expect.poll(highlight).toEqual(["map.ts", "DIV", text.indexOf("map.ts")]);
});

test("Find visits formatted text before link destinations and fence languages", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  const text =
    "**map**.ts [reference](map.ts) [source](lib/map.ts)\n\n~~~bash\nbash\n~~~\n\n> ~~~bash\n> bash\n> echo hello\n> ~~~";
  await seed(page, workspace.dir, [{ type: "agent", text }]);
  await page.keyboard.press("Control+f");
  const find = page.getByRole("searchbox");
  await find.fill("map.ts");
  const highlight = () =>
    page.evaluate(() => {
      const range = [...(CSS.highlights.get("thread-match") ?? [])][0];
      return [range?.toString(), range?.startOffset];
    });
  await expect(page.locator(".thread-find output")).toHaveText("1 of 3");
  await expect.poll(highlight).toEqual(["map.ts", 0]);
  for (const start of [text.indexOf("map.ts"), text.lastIndexOf("map.ts")]) {
    await find.press("Enter");
    await expect.poll(highlight).toEqual(["map.ts", start]);
  }
  await find.press("Enter");
  await expect(page.locator(".prose strong")).toHaveText("map");
  await expect.poll(highlight).toEqual(["map.ts", 0]);
  await find.fill("bash");
  for (const block of [0, 1]) {
    await expect(page.locator(".thread-find output")).toHaveText(`${block + 1} of 4`);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const range = [...(CSS.highlights.get("thread-match") ?? [])][0];
          const code = range?.startContainer.parentElement?.closest("pre");
          return [
            range?.toString(),
            code && [...document.querySelectorAll(".prose pre")].indexOf(code),
          ];
        }),
      )
      .toEqual(["bash", block]);
    await find.press("Enter");
  }
  for (const fence of [text.indexOf("~~~bash"), text.lastIndexOf("~~~bash")]) {
    await expect.poll(highlight).toEqual(["bash", fence + 3]);
    await find.press("Enter");
  }
});

test("Unicode headings and footnotes keep focus inside each reply", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const text =
    "## Café\n\n[Read](#caf%C3%A9) area[^café] site[^שלום]\n\n[^café]: Pond\n\n[^שלום]: Brook";
  await seed(page, workspace.dir, [
    { type: "agent", text },
    { type: "agent", text: "<kbd>F</kbd>\n\n" + text },
  ]);
  const replies = page.locator(".prose");
  await expect(replies).toHaveCount(2);
  for (const reply of await replies.all()) {
    await reply.getByRole("link", { name: "Read" }).click();
    await expect(reply.getByText("Café", { exact: true })).toBeFocused();
    for (const i of [0, 1]) {
      const ref = reply.locator("sup span").nth(i);
      const note = reply.locator(".footnotes li").nth(i);
      await ref.getByRole("link").click();
      await expect(note).toBeFocused();
      await note.getByRole("link").click();
      await expect(ref).toBeFocused();
    }
  }
});

test("Find opens a folded note for decoded text before the same phrase in prose", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  const text = "<details><summary>Survey</summary>R&amp;D</details>\n\n**R**&D";
  await seed(page, workspace.dir, [{ type: "agent", text }]);
  await expect(page.locator(".prose details")).toHaveJSProperty("open", false);
  await page.keyboard.press("Control+f");
  const find = page.getByRole("searchbox");
  await find.fill("R&D");
  await expect(page.locator(".thread-find output")).toHaveText("1 of 2");
  await expect(page.locator(".prose details")).toHaveJSProperty("open", true);
  await find.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const match = [...(CSS.highlights.get("thread-match") ?? [])][0] as Range | undefined;
        return [match?.toString(), match?.startContainer.parentElement?.tagName];
      }),
    )
    .toEqual(["R&D", "STRONG"]);
});

async function mockClipboard(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          document.body.dataset.copied = value;
        },
      },
    });
  });
}

test("email copy decodes the address without URI headers or control characters", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  await mockClipboard(page);
  const text =
    "<kbd>F</kbd> [team](mailto:field%2Bteam@example.invalid?subject=Survey) [broken](mailto:field%FF@example.invalid) [line](mailto:field%0Aname@example.invalid)";
  await seed(page, workspace.dir, [{ type: "agent", text }]);
  for (const address of [
    "field+team@example.invalid",
    "field%FF@example.invalid",
    "field%0Aname@example.invalid",
  ]) {
    const mail = page.locator(".prose span:has(> button)", { hasText: address });
    await expect(mail.locator("bdi")).toHaveText(address);
    await mail.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", address);
  }
});

test("a section link opens all enclosing notes", async ({ workspace }) => {
  const page = await workspace.open(peer);
  await seed(page, workspace.dir, [
    {
      type: "agent",
      text: "[Read](#survey)\n\n<details><summary>North</summary>\n\n<details><summary>Notes</summary>\n\n## Survey\n\n</details>\n\n</details>",
    },
  ]);
  const heading = page.locator(".prose details details h2");
  await expect(heading).toBeAttached();
  await expect(heading).toBeHidden();
  await page.getByRole("link", { name: "Read", exact: true }).click();
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
});

test("escaped filenames in drive paths open the intended file and line", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const cases = ["my_file.js", "report(final).md"];
  const links = [];
  for (const name of cases) {
    const path = join(workspace.dir, name);
    await writeFile(
      path,
      Array.from({ length: 120 }, (_, i) => name + " line " + (i + 1)).join("\n"),
    );
    const escaped = path.replaceAll(" ", "%20").replace(/[\\_()]/g, "\\$&");
    links.push("[" + name + "](" + escaped + ":73)");
  }
  await seed(page, workspace.dir, [{ type: "agent", text: links.join(" ") }]);
  for (const name of cases) {
    await page.locator(".prose").getByRole("link", { name, exact: true }).click();
    await expect(page.locator(".cm-content")).toContainText(name + " line 73");
  }
});

test("reply links stay in their message or open a project file or folder", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  const dir = join(workspace.dir, "src");
  await mkdir(dir);
  const file = join(dir, "units.js");
  await writeFile(file, Array.from({ length: 120 }, (_, i) => "// unit " + (i + 1)).join("\n"));
  await writeFile(join(workspace.dir, "main.js"), await readFile(file));
  const hidden = join(dir, "_survey.js");
  await writeFile(hidden, await readFile(file));
  const drive =
    "[drive backslash](C:\\survey\\map.js:73) ![chart](C:/survey/map.svg) ![unsafe image](javascript:alert)";
  const text =
    drive +
    " [absolute](" +
    file.replaceAll(" ", "%20") +
    ":73) [underscore](" +
    hidden.replaceAll(" ", "%20") +
    ":73)\n\n## Map\n\n<kbd>F</kbd> [single](main.js:73) [drive](C:/survey/map.js) [unsafe](javascript:alert) [heading](#map) [mail](mailto:field@example.invalid) note[^1]\n\n[dot](./src/units.js) [folder](src/) [project](./) [win](src\\units.js) [range](src/units.js#L73-L75) [local](" +
    pathToFileURL(file).href +
    ") ![local image](" +
    pathToFileURL(file).href +
    ") [blocked](../outside.txt)\n\nSurvey (" +
    pathToFileURL(file).href +
    ")\n\n[^1]: Map notes";
  await seed(page, workspace.dir, [
    { type: "agent", text: text.replace("<kbd>F</kbd>", "F") },
    { type: "agent", text },
  ]);
  const prose = page.locator(".prose").last();
  const link = (name: string) => prose.getByRole("link", { name, exact: true });
  await expect(link("drive")).toBeVisible();
  await expect(page.getByRole("link", { name: "drive backslash" })).toHaveCount(2);
  await expect(page.getByRole("link", { name: "chart", exact: true })).toHaveCount(2);
  await expect(page.getByRole("link", { name: "unsafe image" })).toHaveCount(0);
  await expect(link("unsafe")).toHaveCount(0);
  await link("single").click();
  await expect(page.locator(".cm-content")).toContainText("// unit 73");
  const scroller = page.locator(".ws-editor .cm-scroller");
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(500);
  await scroller.evaluate((el) => (el.scrollTop = 120));
  await page.getByRole("button", { name: "Browse files", exact: true }).click();
  await expect(scroller).toHaveCount(0);
  await page.getByRole("button", { name: "File tab main.js", exact: true }).click();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeCloseTo(120, 0);
  await link("single").click();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(500);
  await link("heading").click();
  await expect(prose.getByText("Map", { exact: true })).toBeFocused();
  await link("1").click();
  await expect(prose.locator("li")).toBeFocused();
  await prose.locator("li a").click();
  await expect(prose.locator("sup span")).toBeFocused();
  await expect(link("mail")).toHaveCount(0);
  await expect(prose).toContainText("field@example.invalid");
  await link("project").click();
  await expect(page.getByText("main.js", { exact: true }).last()).toBeVisible();
  await expect(page.getByText("src", { exact: true }).last()).toBeVisible();
  await link("folder").click();
  const filter = page.getByLabel("Filter files");
  await filter.fill("extra");
  await writeFile(join(dir, "units-extra.js"), "// Fresh");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("units-extra.js", { exact: true }).last()).toBeVisible();
  await expect(filter).toHaveValue("extra");
  await filter.clear();
  for (const label of [
    "dot",
    "win",
    "local",
    "local image",
    pathToFileURL(file).href,
    "range",
    "absolute",
    "underscore",
  ]) {
    await link("folder").click();
    await expect(page.locator(".cm-content")).toHaveCount(0);
    await expect(page.getByText("units.js", { exact: true }).last()).toBeVisible();
    await link(label).click();
    await expect(page.locator(".cm-content")).toContainText(
      ["range", "absolute", "underscore"].includes(label) ? "// unit 73" : "// unit 1",
    );
  }
  await link("blocked").click();
  await expect(page.locator(".ws-message[role=alert]")).toBeVisible();
  await link("dot").click();
  await button(page, "Edit file").click();
  const editor = page.getByLabel("Edit file contents");
  await editor.press("ControlOrMeta+a");
  await page.keyboard.type("Keep this draft");
  await unlink(file);
  await mkdir(file);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("regular file");
  await expect(editor).toHaveText("Keep this draft");
  await expect(button(page, "Copy my changes")).toBeEnabled();
  await expect(button(page, "Save changes")).toBeDisabled();
});
test("agent output groups messages and edits and keeps unsafe markup inert", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  const calls: string[] = [];
  await page.route("https://survey.invalid/**", (r) => {
    calls.push(r.request().url());
    return r.abort();
  });
  const tool = (id: string, kind: string, detail: string) => ({
    type: "tool",
    title: id,
    id,
    kind,
    detail,
    status: "completed",
  });
  const message = (i: number) => ({
    type: "activity",
    id: "message:" + i,
    title: "root → assistant / toolu_1",
    append: false,
    text: "**Summary** of work",
  });
  await seed(page, workspace.dir, [
    message(1),
    message(2),
    {
      type: "subagent",
      parentId: "root",
      sessionId: "assistant",
      title: "Check units",
      state: "Idle",
      description: null,
      cancellable: false,
      transcript: "**Two units** in [map](./map)\nagentId: sample (use SendMessage)",
    },
    tool("Check", "execute", "\u001b[32mDone\u001b[0m"),
    tool(
      "Edit",
      "edit",
      `--- ${workspace.dir}/map\n+++ ${workspace.dir}/map\n@@ -1 +1,2 @@\n-red\n+const path = "${workspace.dir}/map"\n+++ ${workspace.dir}/literal`,
    ),
    { type: "media", mimeType: "text/csv", data: "YSxiCg==" },
    {
      type: "agent",
      text: "<kbd>F</kbd><img src='https://survey.invalid/image' onerror='alert(1)'><script>alert(1)</script> [bad](javascript:alert(1))\n\n```mermaid\nunknown diagram\n```",
    },
  ]);
  const transcript = page.locator(".transcript-scroll");
  await page.getByRole("button", { name: "2 agent messages" }).click();
  await page.getByText("To Check units", { exact: true }).first().click();
  await expect(transcript.locator("strong").filter({ hasText: "Summary" }).first()).toBeVisible();
  await page
    .getByText(/Subagent.*Check units/)
    .first()
    .click();
  await expect(page.getByText("Two units", { exact: true })).toBeVisible();
  await expect(page.getByText(/agentId:/)).not.toBeVisible();
  await expect(page.getByRole("link", { name: "map", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "1 command · 1 file edit" }).click();
  await page.locator(".tool-title").filter({ hasText: "Check" }).click();
  await expect(page.locator(".tool pre code")).toHaveText("Done");
  await page.locator(".tool-title").filter({ hasText: "Edit" }).click();
  await expect(page.locator('.ws-patch [data-sign="-"]').last()).toHaveText("-red");
  await expect(page.locator(".ws-patch")).toContainText("--- map");
  await expect(page.locator(".ws-patch")).toContainText(`+const path = "${workspace.dir}/map"`);
  await expect(page.locator(".ws-patch")).toContainText(`+++ ${workspace.dir}/literal`);
  await expect(page.getByText("Download text/csv")).toHaveAttribute("download", "attachment.csv");
  await expect(transcript.locator("script,img,a[href^=javascript]")).toHaveCount(0);
  await expect(transcript.getByRole("status")).toContainText("Couldn’t preview");
  expect(calls).toEqual([]);
});

test("save a returned document through the local viewer", async ({ workspace, page: web }) => {
  const page = await workspace.open(peer);
  const id = await seed(page, workspace.dir, [
    { type: "media", mimeType: "text/csv", data: "YSxiCg==" },
  ]);
  const path = join(workspace.dir, "survey.csv");
  await writeFile(path, "Keep this survey");
  await workspace.application.evaluate(({ dialog }, filePath) => {
    let first = true;
    dialog.showSaveDialog = async (_win, options?: Electron.SaveDialogOptions) => {
      if (options?.defaultPath !== "attachment.csv") throw Error("Unexpected filename");
      const canceled = first;
      first = false;
      return { canceled, filePath };
    };
  }, path);
  await page.evaluate(() =>
    (window as typeof window & { desktop: Native }).desktop.saveAttachment!("csv", "YSxiCg=="),
  );
  expect(await readFile(path, "utf8")).toBe("Keep this survey");
  await page.getByText("Download text/csv").click();
  await expect.poll(() => readFile(path, "utf8").catch(() => "")).toBe("a,b\n");
  await web.evaluate(
    (threadId) =>
      window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
    id,
  );
  const saving = web.waitForEvent("download");
  await web.getByText("Download text/csv").click();
  const download = await saving;
  expect(download.suggestedFilename()).toBe("attachment.csv");
  expect(await readFile(await download.path(), "utf8")).toBe("a,b\n");
});

test("a narrow table scrolls and a running tool shows elapsed time", async ({
  page,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const id = await seed(desktop, workspace.dir, [
    {
      type: "agent",
      text: "|Area|Section|Description|Materials|Units|Total|Completed|Remaining|\n|---|---|---|---|---|---|---|---|\n|Area|Northern|Marshland|Paper|Second|Average|Monday|Several|",
    },
  ]);
  await page.setViewportSize({ width: 390, height: 780 });
  await page.evaluate(
    (threadId) =>
      window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
    id,
  );
  const table = page.locator(".table-scroll");
  await expect(table).toBeVisible();
  expect(await table.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(
    await table
      .locator("th")
      .first()
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      }),
  ).toBe(1);
  await expect(page.locator(".message-meta time")).toContainText(
    String(new Date(Date.now() - 86400000).getFullYear()),
  );
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("hold command");
  await prompt.press("Enter");
  const timer = page.getByLabel("Elapsed time");
  await expect(timer).toBeVisible();
  const initial = await timer.innerText();
  await expect(timer).not.toHaveText(initial);
  await desktop.locator(".composer .stop").click();
  await expect(timer).toHaveCount(0);
});
