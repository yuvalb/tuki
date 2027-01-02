import { type Page, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const input = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const label = "[snapshot.png ×]";

test("compact chat keeps actions reachable without moving the conversation", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await input(web).fill("Check the route");
  await input(web).press("Enter");
  for (const page of [desktop, web]) {
    const answer = page.locator(".message.agent").last();
    await expect(answer).toContainText("Received: Check the route");
    await expect(input(page)).toHaveAttribute("placeholder", "Ask anything…");
    const composer = page.locator(".composer").first();
    expect((await composer.boundingBox())!.height).toBeLessThanOrEqual(90);
    expect((await page.locator(".center .topbar").boundingBox())!.height).toBeLessThanOrEqual(40);
    const before = await answer.boundingBox();
    const copy = answer.getByRole("button", { name: "Copy", exact: true });
    await copy.focus();
    await expect(answer.locator(".message-meta")).toHaveCSS("opacity", "1");
    await expect(copy).toBeInViewport({ ratio: 1 });
    expect(await answer.boundingBox()).toEqual(before);
  }
  await web.setViewportSize({ width: 390, height: 720 });
  await button(web, "Tools").click();
  await web.getByRole("menuitem", { name: /Files/ }).click();
  await expect(web.getByRole("tab", { name: "Files" })).toBeVisible();
});

test("collapsing a long queue is local and preserves delivery order", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const prompts = ["One", "Two", "Three", "Four"];
  await input(web).fill("approval");
  await input(web).press("Enter");
  await expect(button(web, "Allow once")).toBeVisible();
  const rows = (page: Page) =>
    page.getByRole("region", { name: "Queued messages" }).locator(".row span");
  for (const prompt of prompts) {
    await input(web).fill(prompt);
    await input(web).press("Enter");
    await expect(input(web)).toHaveValue("");
  }
  for (const page of [desktop, web]) {
    await expect(button(page, "Show all 4 queued messages")).toBeVisible();
    await expect(rows(page)).toHaveText(["One"]);
  }
  await button(web, "Edit queued prompt").click();
  const editor = web.getByRole("textbox", { name: "Queued message", exact: true });
  await expect(editor).toBeFocused();
  await expect(editor).toBeInViewport({ ratio: 1 });
  await expect(editor).toHaveValue("One");
  await button(web, "Cancel edit").click();
  await button(desktop, "Show all 4 queued messages").click();
  await expect(rows(desktop)).toHaveText(prompts);
  await expect(rows(web)).toHaveText(["One"]);
  await button(web, "Allow once").click();
  for (const page of [desktop, web]) {
    await expect(page.locator(".message.agent .prose")).toHaveText([
      "Permission: once",
      ...prompts.map((text) => "Received: " + text),
    ]);
  }
});

test("Usage stays account scoped across projects and viewers", async ({ workspace, page: web }) => {
  const desktop = await workspace.open(peer);
  await input(desktop).fill("Project neighbor");
  await input(desktop).press("Enter");
  await expect(desktop.getByText("Received: Project neighbor")).toBeVisible();
  for (const title of ["First note", "Another note"]) {
    await button(desktop, "New thread in No Project").click();
    await expect(desktop.locator(".center .crumb strong")).toHaveText("New thread");
    await input(desktop).fill(title);
    await input(desktop).press("Enter");
    await expect(desktop.getByText("Received: " + title)).toBeVisible();
  }
  for (const page of [desktop, web]) {
    await page.keyboard.press("Control+u");
    const usage = page.getByRole("dialog", { name: "Usage" });
    await expect(usage.getByText("Limits unavailable")).toBeVisible();
    await expect(usage.getByRole("table")).toHaveCount(0);
    await expect(usage.getByText(/Project neighbor|First note|Another note/)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "General", exact: true }).click();
    await expect(page.getByRole("heading", { name: /Appearance/ })).toBeVisible();
  }
});

test("settings search and exact commands in each viewer", async ({ page: web, workspace }) => {
  const desktop = await workspace.open(peer);
  for (const page of [desktop, web]) {
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("combobox", { name: "Commands and threads" })).toBeFocused();
    await expect(page.getByRole("option", { name: /Settings/ })).toHaveCount(0);
    await page.getByRole("combobox").fill("Settings");
    const option = page.getByRole("option", { name: /Settings/ }).first();
    await expect(option.locator("mark")).toHaveText("Settings");
    await option.click();
    const search = page.getByRole("searchbox", { name: "Search settings" });
    for (const [query, label] of [
      ["suggestions", "Suggest next prompt"],
      ["font size", "Chat font size"],
      ["Needs attention", "Notifications"],
      ["Apply to", "Default model"],
      ["browser control", "Browser control · New threads"],
      ["sign in", "Your agents"],
    ] as const) {
      await search.fill(query);
      await page.getByRole("button", { name: new RegExp(label) }).click();
      await expect(page.locator("[data-setting]:focus")).toBeVisible();
      await expect(search).toHaveValue("");
    }
    if (page === desktop) {
      await search.fill("install");
      await page.getByRole("button", { name: /Add an agent/ }).click();
      await expect(page.getByRole("searchbox", { name: "Search agents" })).toBeFocused();
    }
    await search.fill("xyz");
    await expect(page.getByText("No matching settings")).toBeVisible();
    await search.clear();
    await expect(page.getByRole("heading", { name: "Your agents" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("combobox", { name: "Commands and threads" })).toBeFocused();
    await expect(page.getByRole("option", { name: /Settings/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
  await web.keyboard.press("Control+k");
  await web.getByRole("combobox").fill("Toggle browser");
  await web.getByRole("option", { name: /Toggle browser/ }).click();
  await expect(web.locator(".tuki-browser")).toBeVisible();
  await web.keyboard.press("Control+k");
  await expect(web.getByRole("combobox", { name: "Commands and threads" })).toBeFocused();
  await expect(web.getByRole("option", { name: /Toggle browser/ })).toHaveCount(0);
  await web.keyboard.press("Escape");
});

async function paste(page: Page, at?: number) {
  await input(page).evaluate((node: HTMLTextAreaElement, at) => {
    node.focus();
    if (at !== undefined) node.setSelectionRange(at, at);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["two"], "snapshot.png", { type: "image/png" }));
    node.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  }, at);
}

async function holdRead(page: Page) {
  const gate = await page.evaluateHandle(() => {
    const original = FileReader.prototype.readAsDataURL;
    const gate = Promise.withResolvers<void>();
    FileReader.prototype.readAsDataURL = function (blob) {
      FileReader.prototype.readAsDataURL = original;
      void gate.promise.then(() => original.call(this, blob));
    };
    return () => gate.resolve();
  });
  return async () => {
    await gate.evaluate((resume) => resume());
    await gate.dispose();
  };
}

test("typing a repeated character before a delayed paste keeps the insertion point", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const entry = input(web);
  await entry.fill("abc");
  const release = await holdRead(web);
  await paste(web, 1);
  await entry.press("Home");
  await entry.press("a");
  await release();
  await expect(input(desktop)).toHaveValue("aa" + label + "bc");
});

test("a pasted file bounds both sides of a completion and leaves literal brackets alone", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const entry = input(desktop);
  await entry.fill("Ready");
  await entry.press("Enter");
  await expect(desktop.locator(".message.agent .prose")).toHaveText("Received: Ready");
  await entry.fill("tail");
  await paste(desktop, 0);
  await expect(entry).toHaveValue(label + "tail");
  await entry.press("Home");
  await entry.pressSequentially("/re");
  await expect(desktop.getByRole("option", { name: /\/review/ })).toBeVisible();
  await entry.press("Tab");
  await expect(entry).toHaveValue("/review " + label + "tail");
  await expect(entry).toHaveJSProperty("selectionStart", "/review ".length);
  await entry.press("End");
  await paste(desktop);
  await expect(entry).toHaveValue("/review " + label + "tail" + label);
  await entry.pressSequentially("$ex");
  await expect(desktop.getByRole("option", { name: /\$explain/ })).toBeVisible();
  await entry.press("Tab");
  await expect(input(web)).toHaveValue("/review " + label + "tail" + label + "$explain ");
  await entry.press("ControlOrMeta+a");
  await desktop.keyboard.insertText("[todo]");
  await expect(input(web)).toHaveValue("[todo]");
  await expect(button(web, "Remove image, snapshot.png")).toHaveCount(0);
});

test("Undo after Reuse prompt restores text on both sides of a pasted file", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const entry = input(desktop);
  await entry.fill("Ready");
  await entry.press("Enter");
  await expect(desktop.locator(".message.agent .prose")).toHaveText("Received: Ready");
  await entry.fill("left right");
  await paste(desktop, 5);
  await expect(entry).toHaveValue("left " + label + "right");
  await desktop.locator(".message.user").hover();
  await button(desktop, "Reuse prompt").click();
  await button(desktop, "Replace text and keep files").click();
  await expect(input(web)).toHaveValue("Ready" + label);
  await expect(entry).toHaveValue("Ready" + label);
  await entry.press("ControlOrMeta+z");
  await expect(entry).toHaveValue("left " + label + "right");
  await expect(input(web)).toHaveValue("left " + label + "right");
  await expect(button(web, "Remove image, snapshot.png")).toHaveCount(1);
});

test("a pending paste stays with its original agent when another viewer switches", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: "v2-startup" });
  const picker = desktop.getByRole("button", { name: /^Select model,/ });
  await input(web).fill("Keep this text");
  await expect(input(desktop)).toHaveValue("Keep this text");
  await expect(picker).toHaveAccessibleName("Select model, Claude Code, Basic");
  const release = await holdRead(web);
  await paste(web, 5);
  await picker.click();
  await desktop.getByRole("option", { name: "Codex", exact: true }).click();
  await expect(picker).toHaveAccessibleName("Select model, Codex, Basic");
  await release();
  await expect(web.getByRole("alert")).toContainText("attach the file again");
  await expect(input(desktop)).toHaveValue("Keep this text");
  await expect(button(desktop, "Remove image, snapshot.png")).toHaveCount(0);
});

test("a pending paste follows local edits but never a replacement by the other viewer", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const entry = input(web);
  await entry.fill("leftright");
  await paste(web, 4);
  await expect(entry).toHaveValue("left" + label + "right");
  const release = await holdRead(web);
  await paste(web, 4);
  await entry.press("X");
  await entry.press("End");
  await entry.press("Y");
  await release();
  await expect(input(desktop)).toHaveValue("left" + label + "X" + label + "rightY");
  const finish = await holdRead(web);
  await paste(web, 1);
  await input(desktop).fill("New draft");
  await expect(entry).toHaveValue("New draft");
  await finish();
  await expect(web.getByRole("alert")).toContainText("Paste the file again");
  await expect(entry).toHaveValue("New draft");
  await expect(button(desktop, "Remove image, snapshot.png")).toHaveCount(0);
});

test("a delayed paste stays after the completed command", async ({ page: web, workspace }) => {
  const desktop = await workspace.open(peer);
  const entry = input(web);
  await entry.fill("Ready");
  await entry.press("Enter");
  await expect(web.locator(".message.agent .prose")).toHaveText("Received: Ready");
  await entry.pressSequentially("/re");
  await expect(web.getByRole("option", { name: /\/review/ })).toBeVisible();
  const release = await holdRead(web);
  await paste(web, 3);
  await entry.press("Tab");
  await expect(entry).toHaveValue("/review ");
  await release();
  await expect(input(desktop)).toHaveValue("/review " + label);
});

test("a repeated prefix in a queued edit moves the file with its text", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const entry = input(desktop);
  await entry.fill("approval");
  await entry.press("Enter");
  await expect(button(web, "Allow once")).toBeVisible();
  await entry.fill("abc");
  await paste(desktop, 1);
  await expect(entry).toHaveValue("a" + label + "bc");
  await entry.press("Enter");
  await button(web, "Edit queued prompt").click();
  const queued = web.getByRole("textbox", { name: "Queued message" });
  await expect(queued).toHaveValue("abc");
  await queued.press("Home");
  await queued.press("a");
  await button(web, "Save edit").click();
  await expect(queued).toHaveCount(0);
  await button(desktop, "Allow once").click();
  await expect(web.locator(".message.agent .prose").last()).toHaveText("Received: aa bc");
});

test("queued edits retain file boundaries without combining a split path into a project link", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const entry = input(desktop);
  await entry.fill("approval");
  await entry.press("Enter");
  await expect(button(web, "Allow once")).toBeVisible();
  await entry.fill('@"notes.md"');
  await paste(desktop, 4);
  await expect(entry).toHaveValue('@"no' + label + 'tes.md"');
  await entry.press("Enter");
  await button(web, "Edit queued prompt").click();
  const queued = web.getByRole("textbox", { name: "Queued message" });
  await expect(queued).toHaveValue('@"notes.md"');
  await queued.press("Home");
  await queued.pressSequentially("context test ");
  await queued.press("End");
  await queued.press("!");
  await button(web, "Save edit").click();
  await expect(queued).toHaveCount(0);
  await button(desktop, "Allow once").click();
  await expect(web.getByText("Blocks text,image,text", { exact: true })).toBeVisible();
});

test("the native editor highlights accepted commands, skills and paths on both viewers", async ({
  page: web,
  workspace,
}) => {
  await writeFile(join(workspace.dir, "team notes.md"), "Shared notes");
  const desktop = await workspace.open(peer);
  const entry = input(desktop);
  await entry.fill("Ready");
  await entry.press("Enter");
  await expect(desktop.locator(".message.agent .prose")).toHaveText("Received: Ready");
  await entry.fill("/re");
  await desktop.getByRole("option", { name: /\/review/ }).click();
  await entry.pressSequentially("$ex");
  await expect(desktop.getByRole("option", { name: /\$explain/ })).toBeVisible();
  await entry.press("Tab");
  await entry.pressSequentially("@team");
  await desktop.getByRole("option", { name: /team notes\.md/ }).click();
  const draft = '/review $explain @"team notes.md" ';
  for (const viewer of [desktop, web]) {
    await expect(input(viewer)).toHaveValue(draft);
    await expect(viewer.locator(".prompt-decoration mark")).toHaveText([
      "/review",
      "$explain",
      '@"team notes.md"',
    ]);
  }
  await web.setViewportSize({ width: 390, height: 844 });
  await input(web).fill(draft.repeat(40));
  await input(web).press("ControlOrMeta+End");
  await expect
    .poll(() =>
      input(web).evaluate((node) => {
        const highlights = node.parentElement!.querySelector(".prompt-decoration")!;
        return node.scrollTop > 0 && Math.abs(node.scrollTop - highlights.scrollTop) <= 1;
      }),
    )
    .toBe(true);
  await input(web).fill('email@example.org, https://example.org, an unfinished @"file');
  await expect(web.locator(".prompt-decoration")).toHaveCount(0);
});

test("each empty thread keeps its parrot across viewers and reload until the first message", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const viewers = [desktop, web];
  const scene = (page: Page) => page.locator(".welcome .parrot-scene");
  const grass = (page: Page) => page.locator(".composer-frame .prompt-grass");
  const expectPerch = async (page: Page) => {
    const { offset, above, below } = await scene(page).evaluate((svg) => {
      const art = svg.getBoundingClientRect();
      const title = svg
        .closest(".welcome")!
        .querySelector(".welcome-project")!
        .getBoundingClientRect();
      const lawn = svg.closest(".chat")!.querySelector(".prompt-grass")!.getBoundingClientRect();
      return {
        offset: art.left - lawn.left,
        above: art.top - title.bottom,
        below: lawn.top - art.bottom,
      };
    });
    expect(offset).toBeCloseTo(-10, 0);
    expect(above).toBeGreaterThan(0);
    expect(above).toBeCloseTo(below, 0);
    await expect(grass(page)).toHaveCSS("pointer-events", "none");
  };
  const promptPositions = () =>
    Promise.all(
      viewers.map((viewer) =>
        input(viewer).evaluate((field) => {
          const chat = field.closest(".chat")!.getBoundingClientRect();
          const area = field.closest(".composer-area")!.getBoundingClientRect();
          const { left, width, bottom } = field.closest(".composer")!.getBoundingClientRect();
          return { left, width, bottom, gap: chat.bottom - area.bottom };
        }),
      ),
    );
  const artwork = (page: Page) =>
    scene(page).evaluate((svg) => ({
      grass: svg.closest(".chat")!.querySelector(".prompt-grass")!.innerHTML,
      pose: svg.querySelector(".parrot")?.getAttribute("transform"),
      paths: Array.from(svg.querySelectorAll(".parrot path, .parrot-tail path"), (path) => [
        path.getAttribute("fill"),
        path.getAttribute("d"),
      ]),
    }));
  const strips = new Set<string>();
  // Fixed thread IDs select two different palettes in the same project.
  for (const [id, title, color, perch] of [
    ["00000000-0000-4000-8000-000000000001", "Field notes", "#ff7296", -16],
    ["00000000-0000-4000-8000-000000000002", "Trail guide", "#ff424d", 6],
  ] as const) {
    await desktop.evaluate(
      (thread) =>
        window.tuki.remote.request({
          type: "importThread",
          data: { thread, entries: [], usage: [] },
        }),
      { id, title, workspace: workspace.dir, provider: "claude", updated: Date.now() },
    );
    for (const viewer of viewers) {
      await viewer
        .getByRole("navigation", { name: "Projects" })
        .getByText(title, { exact: true })
        .click();
      await expect(viewer.locator(".center .crumb strong")).toHaveText(title);
      const heading = viewer.locator(".welcome h1");
      await expect(heading).toHaveText(basename(workspace.dir));
      await expect(heading).toHaveCSS("text-align", "center");
      await expect(viewer.locator(".welcome p")).toHaveCount(0);
      await expect(scene(viewer)).toHaveAttribute("aria-hidden", "true");
      await expect(
        scene(viewer).locator(`.parrot-head path[fill="${color}"]`).first(),
      ).toBeVisible();
      const placement = await scene(viewer).evaluate((svg) => {
        const chat = svg.closest(".chat")!.getBoundingClientRect();
        const title = svg.closest(".welcome")!.querySelector("h1")!.getBoundingClientRect();
        const group = (selector: string) => svg.querySelector<SVGGElement>(selector)!;
        const branch = group(".parrot-branch").getScreenCTM()!;
        const pose = branch.inverse().multiply(group(".parrot").getScreenCTM()!);
        return {
          titleX: (title.left + title.width / 2 - chat.left) / chat.width,
          x: pose.e,
          y: pose.f,
          height: pose.d,
          rightFacing:
            group(".parrot-beak").getBoundingClientRect().left >
            group(".parrot-eye").getBoundingClientRect().right,
        };
      });
      await expectPerch(viewer);
      expect(placement.titleX).toBeCloseTo(0.5);
      expect(placement.x).toBeCloseTo(perch);
      expect(placement.y).toBeCloseTo(0);
      expect(placement.height).toBeCloseTo(1);
      expect(placement.rightFacing).toBe(true);
    }
    const current = await artwork(desktop);
    expect(await artwork(web)).toEqual(current);
    strips.add(current.grass);
  }
  expect(strips.size).toBe(2);
  const selected = await artwork(desktop);
  await web.emulateMedia({ reducedMotion: "no-preference" });
  await expect(scene(web).locator(".parrot-head")).not.toHaveCSS("animation-name", "none");
  await web.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(() => scene(web).evaluate((svg) => svg.getAnimations({ subtree: true }).length))
    .toBe(0);
  await web.reload();
  await expect(web.locator(".center .crumb strong")).toHaveText("Trail guide");
  expect(await artwork(web)).toEqual(selected);
  const idle = await promptPositions();
  for (const position of idle) expect(position.gap).toBeCloseTo(0, 0);
  const initialHeight = await input(web).evaluate((field) => field.clientHeight);
  await input(web).fill("First line\nSecond line\nThird line\nFourth line");
  await expect(input(desktop)).toHaveValue(await input(web).inputValue());
  for (const viewer of viewers) {
    expect(await input(viewer).evaluate((field) => field.clientHeight)).toBeGreaterThan(
      initialHeight,
    );
    await expectPerch(viewer);
  }
  await input(web).fill("Start here");
  await expect(input(desktop)).toHaveValue("Start here");
  for (const viewer of viewers) expect(await artwork(viewer)).toEqual(selected);
  expect(await promptPositions()).toEqual(idle);
  await input(web).press("Enter");
  for (const viewer of viewers) {
    await expect(viewer.locator(".message.user .bubble")).toHaveText("Start here");
    await expect(scene(viewer)).toHaveCount(0);
    await expect(grass(viewer)).toHaveCount(0);
  }
  expect(await promptPositions()).toEqual(idle);
});

test("a typed first prompt sends once and both clients can inspect the next turn's tools", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await expect(input(web)).toHaveAttribute("placeholder", "Ask anything…");
  await button(web, "Attach").click();
  await expect(web.locator(".prompt-hints")).toHaveText(
    /\/ commands.*\$ skills.*@ files and chats.*# pull requests/,
  );
  await web.keyboard.press("Escape");
  const prompt = "Show how the project fits together";
  for (const viewer of [desktop, web]) {
    await expect(viewer.locator(".welcome h1")).toBeVisible();
    await expect(viewer.locator(".composer-area .suggestions")).toHaveCount(0);
    await expect(button(viewer, "Create a visual")).toHaveCount(0);
  }
  await input(web).fill(prompt);
  await expect(input(desktop)).toHaveValue(prompt);
  await input(web).press("Enter");
  for (const viewer of [desktop, web]) {
    await expect(viewer.locator(".message.user .bubble")).toHaveText([prompt]);
    await expect(viewer.locator(".message.agent .prose")).toHaveText(["Received: " + prompt]);
    await expect(input(viewer)).toHaveValue("");
  }
  await input(desktop).fill("inspect tool output");
  await input(desktop).press("Enter");
  for (const viewer of [desktop, web]) {
    await expect(viewer.locator(".message.agent .prose").last()).toHaveText("Two files found.");
    const tool = viewer.locator("details.tool");
    await expect(tool.getByRole("img", { name: "completed" })).toBeVisible();
    await expect(tool.locator("code")).toHaveCount(0);
    await viewer.emulateMedia({ reducedMotion: "reduce" });
    expect(
      await tool.evaluate((node) => getComputedStyle(node, "::details-content").transitionDuration),
    ).toBe("0s");
    await tool.getByText("Inspect files").click();
    await expect(tool.getByText("JSON", { exact: true })).toBeVisible();
    await expect(tool.locator("pre code")).toHaveJSProperty(
      "textContent",
      '{\n  "files": [\n    "notes.txt",\n    "README.md"\n  ]\n}',
    );
    await expect(tool.getByRole("button", { name: "Copy" })).toBeVisible();
  }
  await input(desktop).fill("group command output");
  await input(desktop).press("Enter");
  for (const viewer of [desktop, web]) {
    const group = button(viewer, "Ran 3 commands · 1 failed");
    await expect(group).toHaveAttribute("aria-expanded", "false");
    const copy = viewer
      .locator(".message.user")
      .last()
      .getByRole("button", { name: "Copy", exact: true });
    await copy.focus();
    expect((await copy.boundingBox())!.y + (await copy.boundingBox())!.height).toBeLessThanOrEqual(
      (await group.boundingBox())!.y,
    );
    await group.click({ trial: true, position: { x: 8, y: 2 } });
    await expect(viewer.getByText("Check files", { exact: true })).toHaveCount(0);
    await expect(viewer.getByText("Compile files", { exact: true })).toHaveCount(0);
    await group.click();
    await expect(viewer.locator(".group-member .tool-title")).toHaveText([
      "Prepare files",
      "Check files",
      "Compile files",
    ]);
    await expect(
      viewer.locator(".tool summary").filter({ hasText: "Compile files" }),
    ).toContainText("Failed");
    await viewer.getByText("Check files", { exact: true }).click();
    await expect(viewer.getByText(/Output 1/)).toBeVisible();
    await viewer.getByText("Compile files", { exact: true }).click();
    await expect(viewer.getByText(/Output 2/)).toBeVisible();
    await group.click();
    await expect(viewer.getByText("Check files", { exact: true })).toHaveCount(0);
  }
});

test("Enter waits for a pasted image and sends the named attachment after reload", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await input(desktop).fill("check payload");
  await expect(input(web)).toHaveValue("check payload");
  const release = await holdRead(desktop);
  await paste(desktop);
  const upload = desktop.locator(".attachments").getByRole("status");
  await expect(upload.getByText("snapshot.png", { exact: true })).toBeVisible();
  await expect(upload.getByText("0%", { exact: true })).toBeVisible();
  await expect(
    upload.getByRole("button", { name: "Cancel upload batch, snapshot.png", exact: true }),
  ).toBeEnabled();
  await expect(button(desktop, "Send message")).toBeDisabled();
  const project = desktop.locator(".welcome h1").getByRole("button");
  await expect(project).toBeDisabled();
  await input(desktop).press("Enter");
  await expect(input(desktop)).toHaveValue("check payload");
  await input(desktop).press("Home");
  await input(desktop).press("X");
  await release();
  await expect(project).toBeEnabled();
  for (const viewer of [desktop, web]) {
    await expect(button(viewer, "Remove image, snapshot.png")).toBeVisible();
    await expect(button(viewer, "Share files")).toHaveCount(0);
    await expect(viewer.locator(".message.user")).toHaveCount(0);
  }
  await expect(input(desktop)).toHaveValue("Xcheck payload[snapshot.png ×]");
  await expect(input(desktop)).toHaveJSProperty("selectionStart", 1);
  await input(desktop).press("Backspace");
  await expect(input(web)).toHaveValue("check payload[snapshot.png ×]");
  await web.reload();
  await expect(input(web)).toHaveValue("check payload[snapshot.png ×]");
  await expect(button(web, "Remove image, snapshot.png")).toBeVisible();
  await button(web, "Send message").click();
  for (const [name, viewer] of Object.entries({ desktop, web })) {
    await test.step(name + " starts the session and delivers the attachment", async () => {
      await expect(viewer.getByRole("button", { name: /^Select model, .+, Demo$/ })).toBeVisible();
      await expect(viewer.locator(".message.user .bubble")).toHaveText(["check payload"]);
      await expect(viewer.locator(".message.user img")).toHaveAttribute("alt", "snapshot.png");
      await expect(viewer.locator(".attachments")).toHaveCount(0);
      await expect(input(viewer)).toHaveValue("");
      await expect(viewer.locator(".message.agent .prose")).toHaveText(["image/png:dHdv"]);
    });
  }
});
