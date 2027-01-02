import { type Page, test, expect, _electron as electron, chromium } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, readFile, readdir, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubPeer, peer, startWeb } from "@tuki/testing/paths";
import { workspaceWindow } from "../fixtures/desktop-window.ts";
import { desktopOptions, openLocalRenderer } from "../fixtures/scripted-workspace.ts";
type SpeechResult = { transcript: string }[] & { isFinal: boolean };
type SpeechWindow = typeof window & {
  holdSpeech?: boolean;
  cancelledSpeech?: boolean;
  speechCapture: { onresult(event: { results: SpeechResult[] }): void };
};
const prompt = (p: Page) => p.getByRole("textbox", { name: "Message", exact: true });

test("No Project, promotion and shared project context across Electron and web", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tuki-projects-"));
  const data = join(dir, "profile");
  const env: Record<string, string> = {
    ...process.env,
    TUKI_DATA_DIR: data,
    CLAUDE_CONFIG_DIR: join(data, ".claude"),
    CODEX_HOME: join(data, ".codex"),
    TUKI_CLAUDE_ADAPTER: peer,
    TUKI_CODEX_ADAPTER: peer,
  };
  delete env.TUKI_WORKSPACE;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
  const crumb = (page: Page) => page.locator(".center .crumb span");
  const field = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
  const create = async (page: Page, name: string) => {
    await field(page, "Project name").fill(name);
    await button(page, "Create project").click();
    await expect(crumb(page)).toHaveText(name);
  };
  let app, browser;
  const launch = () => electron.launch(desktopOptions(env, dir));
  try {
    app = await launch();
    const desktop = await workspaceWindow(app);
    await expect(crumb(desktop)).toHaveText("No Project");
    const scratch = await crumb(desktop).getAttribute("title");
    if (!scratch) throw new Error("Missing scratch directory");
    expect(scratch).toContain(join("managed", "scratch"));
    await writeFile(join(scratch, "outline.md"), "Keep this file");
    const link = execFileSync(process.execPath, [startWeb], {
      env,
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    })
      .trim()
      .split("\n")
      .at(-1)!;
    browser = await chromium.launch();
    const web = await browser.newPage();
    await web.goto(link);
    await expect(web.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await openLocalRenderer(web, data);
    await expect(crumb(web)).toHaveAttribute("title", scratch);
    await expect(button(web, "Changes")).toHaveCount(0);
    await expect(button(web, "Project actions")).toHaveCount(0);
    await prompt(desktop).fill("Keep this draft");
    await expect(prompt(web)).toHaveValue("Keep this draft");
    await button(desktop, "Thread menu").click();
    await expect(desktop.getByRole("menuitem", { name: "Git worktrees" })).toHaveCount(0);
    await desktop.getByRole("menuitem", { name: "Turn into project" }).click();
    await create(desktop, "Field notes");
    await expect(crumb(web)).toHaveText("Field notes");
    await expect(crumb(web)).toHaveAttribute("title", scratch);
    await expect(prompt(web)).toHaveValue("Keep this draft");
    expect(await readFile(join(scratch, "outline.md"), "utf8")).toBe("Keep this file");
    await button(web, "Settings").click();
    await web.getByRole("button", { name: "Lab", exact: true }).click();
    const contexts = web.getByRole("switch", { name: "Contexts" });
    await contexts.click();
    await expect(contexts).toBeChecked();
    await web.keyboard.press("Escape");
    for (const page of [desktop, web]) {
      await button(page, "Contexts").click();
      await button(page, "Project").click();
      await expect(field(page, "Instructions")).toHaveValue("");
    }
    await field(web, "Notes").fill("Unpublished edit");
    await field(desktop, "Instructions").fill("Use short headings.");
    await field(desktop, "Notes").fill("For review only");
    await button(desktop, "Save context").click();
    await expect(desktop.getByText("Context saved")).toBeVisible();
    await button(web, "Save context").click();
    await expect(web.getByRole("alert")).toContainText("context changed");
    await expect(field(web, "Notes")).toHaveValue("Unpublished edit");
    await button(web, "Discard edits").click();
    await expect(field(web, "Notes")).toHaveValue("For review only");
    await expect(field(web, "Instructions")).toHaveValue("Use short headings.");
    await button(web, "Add notes to draft").click();
    await expect(prompt(web)).toHaveValue("Keep this draft\n\nFor review only");
    await expect(prompt(web)).toBeFocused();
    await button(web, "Contexts").click();
    await button(web, "Project").click();
    await button(desktop, "Back to chat").click();
    await expect(prompt(desktop)).toHaveValue("Keep this draft\n\nFor review only");
    await button(desktop, "Contexts").click();
    await button(desktop, "Project").click();
    const linked = join(dir, "papers");
    await mkdir(linked);
    await button(web, "Link folder").click();
    const folderDialog = web.getByRole("dialog", { name: "Link folder" });
    await folderDialog.getByLabel("Folder path").fill('"' + linked + '"');
    await folderDialog.getByRole("button", { name: "Link folder" }).click();
    await expect(folderDialog).toBeHidden();
    await button(desktop, "New thread in " + linked).click();
    await expect(crumb(desktop)).toHaveAttribute("title", linked);
    await expect(crumb(desktop)).toHaveText("Field notes");
    await prompt(desktop).fill("setup");
    await prompt(desktop).press("Enter");
    await expect(desktop.locator(".message.agent .prose")).toHaveText(
      "Instructions append Use short headings.",
    );
    expect(await readdir(linked)).toEqual([]);
    await button(desktop, "New thread in No Project").click();
    await expect(crumb(desktop)).toHaveText("No Project");
    await expect(crumb(desktop)).not.toHaveAttribute("title", scratch);
    await expect(prompt(desktop)).toHaveValue("");
    await button(desktop, "Contexts").click();
    await button(desktop, "New project").click();
    await expect(desktop.getByRole("checkbox", { name: "Initialize Git" })).not.toBeChecked();
    await button(desktop, "Cancel").click();
    await expect(crumb(desktop)).toHaveText("No Project");
    await button(desktop, "New project").click();
    await create(desktop, "Notebook");
    const desktopThread = await desktop.evaluate(() => sessionStorage.getItem("lastThread"));
    const files = await crumb(desktop).getAttribute("title");
    if (!files) throw new Error("Missing project directory");
    expect(await readdir(files)).not.toContain(".git");
    const layoutErrors = await web.evaluateHandle(() => {
      const errors: string[] = [];
      window.addEventListener("error", (event) => {
        if (event.message.includes("ResizeObserver")) errors.push(event.message);
      });
      return errors;
    });
    await web.setViewportSize({ width: 760, height: 780 });
    await expect(field(web, "Instructions")).toHaveValue("Use short headings.");
    await web.setViewportSize({ width: 390, height: 780 });
    await expect(web.locator("#navigation")).toHaveCount(0);
    await expect(field(web, "Instructions")).toBeInViewport({ ratio: 1 });
    expect(await layoutErrors.jsonValue()).toEqual([]);
    await layoutErrors.dispose();
    await button(web, "Back to chat").click();
    await button(web, "Toggle sidebar").click();
    await expect(web.locator(".center")).toBeHidden();
    await expect(button(web, "No Project")).toBeInViewport({ ratio: 1 });
    await button(web, "New project").click();
    await web.getByRole("checkbox", { name: "Initialize Git" }).check();
    await create(web, "Sample app");
    const gitRoot = await crumb(web).getAttribute("title");
    if (!gitRoot) throw new Error("Missing Git project directory");
    expect(await readdir(gitRoot)).toContain(".git");
    await expect(prompt(web)).toBeInViewport({ ratio: 0.9 });
    await button(web, "Toggle sidebar").click();
    await button(web, "Contexts").click();
    await button(web, "Project").click();
    await expect(web.locator("#navigation")).toHaveCount(0);
    await expect(web.locator("#center")).toBeVisible();
    await expect(field(web, "Instructions")).toBeInViewport({ ratio: 1 });
    await button(web, "Toggle sidebar").click();
    await button(web, "New thread in Notebook").click();
    await expect(crumb(web)).toHaveAttribute("title", files);
    await web.reload();
    await expect(crumb(web)).toHaveText("Notebook");
    await button(web, "Toggle sidebar").click();
    await expect(button(web, "New thread in No Project")).toBeVisible();
    expect(await web.evaluate(() => sessionStorage.getItem("lastThread"))).not.toBe(desktopThread);
    expect(await web.evaluate(() => localStorage.getItem("tuki.selectedThread"))).toBeNull();
    await web.close();
    await app.close();
    app = undefined;
    app = await launch();
    const reopened = await workspaceWindow(app);
    await expect(crumb(reopened)).toHaveText("Notebook");
    expect(await reopened.evaluate(() => sessionStorage.getItem("lastThread"))).toBe(desktopThread);
  } finally {
    await browser?.close();
    await app?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 8 });
  }
});

async function checkContexts(desktop: Page, web: Page, dir: string) {
  const toggle = (page: Page) =>
    page.getByRole("button", { name: "Contexts", exact: true }).first().click();
  const panel = (page: Page) => page.getByRole("region", { name: "Contexts" });
  const file = join(dir, "AGENTS.md");
  await writeFile(join(dir, "CLAUDE.md"), "@AGENTS.md");
  await writeFile(file, "# Local instructions\n<script>throw Error()</script>");
  await prompt(desktop).fill("Draft before viewing contexts");
  await expect(prompt(web)).toHaveValue("Draft before viewing contexts");
  await expect(desktop.getByRole("group", { name: "Workspace shortcuts" })).toMatchAriaSnapshot(`
    - group "Workspace shortcuts":
      - button "Search"
      - button "Bookmarks"
      - button "Workflows"
      - button "Scheduled tasks"
      - button "Contexts"
      - button "New thread"
  `);
  await toggle(desktop);
  await expect(desktop.locator("#center").getByRole("region", { name: "Contexts" })).toBeVisible();
  await expect(desktop.getByRole("navigation", { name: "Projects" })).toBeVisible();
  await panel(desktop)
    .getByRole("button", { name: /^Instructions/ })
    .click();
  await panel(desktop)
    .getByRole("button", { name: /^AGENTS.md/ })
    .click();
  await expect(panel(desktop).locator("pre")).toContainText("<script>throw Error()</script>");
  await expect(panel(web)).toHaveCount(0);
  await toggle(web);
  await expect(web.locator("#center").getByRole("region", { name: "Contexts" })).toBeVisible();
  await panel(web)
    .getByRole("button", { name: /^Memory/ })
    .click();
  await expect(panel(web)).toContainText("No memory found");
  await writeFile(file, "Updated project instructions");
  await panel(web)
    .getByRole("button", { name: /^Instructions/ })
    .click();
  await panel(web)
    .getByRole("button", { name: /^AGENTS.md/ })
    .click();
  await expect(panel(web).locator("pre")).toHaveText("Updated project instructions");
  await expect(panel(desktop).locator("pre")).toContainText("Local instructions");
  await panel(desktop).getByRole("button", { name: "Refresh contexts" }).click();
  // Refresh clears the old preview and catalog before loading the replacement rows.
  await expect(panel(desktop).locator("pre")).toHaveCount(0);
  await panel(desktop)
    .getByRole("button", { name: /^AGENTS.md/ })
    .click();
  await expect(panel(desktop).locator("pre")).toHaveText("Updated project instructions");
  await desktop.locator(".sidebar .thread-name[aria-current]").click();
  await expect(prompt(desktop)).toHaveValue("Draft before viewing contexts");
  await expect(
    desktop.getByRole("button", { name: "Select model, Claude Code, Demo" }),
  ).toBeVisible();
  await expect(panel(web).locator("pre")).toHaveText("Updated project instructions");
  await toggle(web);
  await expect(prompt(web)).toHaveValue("Draft before viewing contexts");
  await prompt(desktop).fill("");
  await expect(prompt(web)).toHaveValue("");
}

async function checkPromptTools(desktop: Page, web: Page, paired: Page) {
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
  async function menu(page: Page, name: string) {
    await button(page, "Attach").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  }
  const formatted = "Review #1 & café";
  await prompt(desktop).fill(formatted);
  await expect(button(desktop, "Prompt tools")).toHaveCount(0);
  await menu(desktop, "Stash");
  await button(desktop, "Stash text").click();
  await expect(prompt(desktop)).toHaveValue("");
  await menu(web, "Stash, 1 saved");
  await expect(web.locator(".stash-title")).toHaveText(formatted);
  await button(web, "Add to draft, prompt 1").click();
  await expect(prompt(desktop)).toHaveValue(formatted);
  await button(web, "Delete stashed prompt 1").click();
  await button(web, "Delete").click();
  await expect(desktop.locator(".stash-title")).toHaveCount(0);
  await expect(desktop.getByRole("region", { name: "Stash" })).toBeVisible();

  // Exercise manual copy without touching the user's system clipboard.
  await desktop.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  });
  await menu(desktop, "Prompt link");
  const copy = button(desktop, "Copy prompt link");
  const field = desktop.getByLabel("Prompt URL");
  const status = desktop.getByRole("region", { name: "Prompt link" }).getByRole("status");
  await prompt(desktop).fill("Garden budget 900");
  await expect(prompt(web)).toHaveValue("Garden budget 900");
  await copy.click();
  await expect(field).toHaveValue(/#prompt=Garden%20budget%20900$/);
  await expect(status).toHaveText("Copy the link below.");
  await prompt(web).fill("");
  await expect(copy).toBeDisabled();
  await expect(field).toHaveCount(0);
  await expect(status).toHaveCount(0);
  await prompt(desktop).fill("x".repeat(8200));
  await copy.click();
  await expect(status).toContainText("Shorten the prompt");
  await prompt(desktop).fill(formatted);
  await expect(status).toHaveCount(0);
  await expect(field).toHaveCount(0);
  await copy.click();
  const url = await field.inputValue();
  await desktop.evaluate(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });
  expect(url).toBe(new URL(paired.url()).origin + "/#prompt=" + encodeURIComponent(formatted));
  await prompt(desktop).fill("Preserve this");
  await expect(prompt(web)).toHaveValue("Preserve this");
  await expect(copy).toBeEnabled();
  await expect(field).toHaveCount(0);
  await expect(status).toHaveCount(0);
  await paired.goto(url);
  await expect(paired.getByText("Prompt from a link")).toBeVisible();
  await expect(prompt(paired)).toHaveValue("Preserve this");
  expect(new URL(paired.url()).hash).toBe("");
  await button(paired, "Add to draft").click();
  const withLink = "Preserve this\n\n" + formatted;
  await expect(prompt(desktop)).toHaveValue(withLink);
  await prompt(desktop).evaluate((input, link) => {
    const data = new DataTransfer();
    data.setData("text/plain", link);
    input.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, url);
  await expect(desktop.getByText("Prompt from a link")).toBeVisible();
  await button(desktop, "Discard").click();
  await expect(prompt(desktop)).toHaveValue(withLink);

  await prompt(web).evaluate((input: HTMLTextAreaElement) =>
    input.setSelectionRange(input.value.length, input.value.length),
  );
  await button(web, "Dictate").click();
  await button(web, "Stop dictation").click();
  await expect(prompt(desktop)).toHaveValue(withLink + " Check the tests");
  await web.evaluate(() => {
    (window as SpeechWindow).holdSpeech = true;
  });
  await button(web, "Dictate").click();
  await expect(web.getByRole("status").filter({ hasText: "Listening" })).toBeVisible();
  await button(web, "Contexts").click();
  await expect.poll(() => web.evaluate(() => (window as SpeechWindow).cancelledSpeech)).toBe(true);
  await web.evaluate(() => {
    (window as SpeechWindow).speechCapture.onresult({
      results: [Object.assign([{ transcript: "Late audio" }], { isFinal: true })],
    });
  });
  await web.keyboard.press("Escape");
  await expect(prompt(web)).toHaveValue(withLink + " Check the tests");
  await expect(web.getByText("Late audio")).toHaveCount(0);

  const dictation = (page: Page) => page.getByRole("switch", { name: "Dictation on this device" });
  await web.keyboard.press("Control+Comma");
  await web.getByRole("button", { name: "Chat & dictation", exact: true }).click();
  await dictation(web).click();
  await web.keyboard.press("Escape");
  await expect(prompt(web)).toHaveValue(withLink + " Check the tests");
  await expect(button(web, "Dictate")).toHaveCount(0);
  await web.reload();
  await expect(prompt(web)).toHaveValue(withLink + " Check the tests");
  await expect(button(web, "Dictate")).toHaveCount(0);
  if (process.platform === "win32") {
    await expect(button(desktop, "Dictate")).toBeVisible();
    await desktop.keyboard.press("Control+Comma");
    await desktop.getByRole("button", { name: "Chat & dictation", exact: true }).click();
    await dictation(desktop).click();
    await expect(dictation(desktop)).not.toBeChecked();
    await expect(desktop.getByLabel("Recognizer", { exact: true })).toBeEnabled();
    await desktop.keyboard.press("Escape");
    await expect(prompt(desktop)).toBeVisible();
    await expect(button(desktop, "Dictate")).toHaveCount(0);
  }
  for (const page of process.platform === "win32" ? [web, desktop] : [web]) {
    await page.keyboard.press("Control+Comma");
    await page.getByRole("button", { name: "Chat & dictation", exact: true }).click();
    await dictation(page).click();
    await page.keyboard.press("Escape");
    await expect(button(page, "Dictate")).toBeVisible();
  }
  await prompt(desktop).fill("");
  await expect(prompt(web)).toHaveValue("");
}

test("Electron and web share a Rust session, survive reconnect and keep history after restart", async () => {
  test.slow();
  const dir = await mkdtemp(join(tmpdir(), "tuki-shared-"));
  execFileSync("git", ["init", "-q", "-b", "main", dir], { windowsHide: true });
  execFileSync(
    "git",
    ["-C", dir, "remote", "add", "origin", "git@github.com:example/project.git"],
    { windowsHide: true },
  );
  const data = join(dir, "profile");
  const env: Record<string, string> = {
    ...process.env,
    TUKI_WORKSPACE: dir,
    TUKI_TEST_GH_COMMAND: JSON.stringify([process.execPath, githubPeer, dir]),
    TUKI_DATA_DIR: data,
    CLAUDE_CONFIG_DIR: join(data, ".claude"),
    CODEX_HOME: join(data, ".codex"),
    TUKI_CLAUDE_ADAPTER: peer,
    TUKI_CODEX_ADAPTER: peer,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  let child: import("node:child_process").ChildProcessWithoutNullStreams;
  let app, browser;
  async function start() {
    child = spawn(process.execPath, [startWeb, "--exit-on-stdin-eof"], {
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stderr.on("data", (b) => {
      if (b.toString().includes("Error:")) console.error(b.toString().replace(/#[a-f0-9]+/g, "#…"));
    });
    return new Promise<string>((done, fail) => {
      let out = "";
      child.stdout.on("data", (b) => {
        out += b;
        const link = out.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
        if (link) done(link);
      });
      child.once("exit", (code) => fail(new Error("Server exited " + code)));
    });
  }
  async function stop() {
    if (child?.exitCode === null) {
      const end = once(child, "exit");
      child.stdin.end();
      await end;
    }
    await expect
      .poll(async () =>
        readFile(join(data, "running.json"), "utf8").then(
          () => true,
          () => false,
        ),
      )
      .toBe(false);
  }
  try {
    await writeFile(join(dir, ".gitignore"), "profile/\n");
    await writeFile(join(dir, "example.txt"), "a shared file");
    const link = await start();
    browser = await chromium.launch();
    const unsigned = await browser.newPage();
    await unsigned.goto(link.split("#")[0] + "#prompt=Review%20before%20adding");
    await expect(unsigned.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    expect(await unsigned.evaluate(() => sessionStorage.getItem("access"))).toBeNull();
    expect(new URL(unsigned.url()).hash).toBe("");
    const server = JSON.parse(await readFile(join(data, "running.json"), "utf8"));
    const response = await fetch("http://127.0.0.1:" + server.port + "/admin", {
      method: "POST",
      headers: { Authorization: "Bearer " + server.token },
      body: JSON.stringify({ type: "phones", action: "pairLocal" }),
    });
    const { origin, pair } = await response.json();
    await unsigned.getByLabel("Private pairing link").fill(origin + "/#pair=" + pair);
    await unsigned.getByRole("button", { name: "Pair device" }).click();
    await expect(unsigned.getByText("Review before adding", { exact: true })).toBeVisible();
    await expect(prompt(unsigned)).toHaveValue("");
    await unsigned.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(prompt(unsigned)).toHaveValue("");
    const web = await browser.newPage();
    await web.addInitScript(() => {
      const speech = window as SpeechWindow;
      class SpeechRecognition {
        declare onresult: SpeechWindow["speechCapture"]["onresult"];
        declare onend: () => void;
        start() {
          if (speech.holdSpeech) {
            speech.speechCapture = this;
            return;
          }
          this.onresult({
            results: [Object.assign([{ transcript: "Check the tests" }], { isFinal: true })],
          });
        }
        stop() {
          this.onend();
        }
        abort() {
          speech.cancelledSpeech = true;
          this.onend();
        }
      }
      Object.assign(window, { SpeechRecognition });
    });
    const errors: string[] = [];
    web.on("pageerror", (e) => errors.push(e.message));
    await web.goto(link + "?test=invalid#bad");
    await expect(web.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await expect(prompt(web)).toHaveCount(0);
    await openLocalRenderer(web, data);
    await expect(prompt(web)).toBeVisible();
    expect(new URL(web.url()).hash).toBe("");
    app = await electron.launch(desktopOptions(env));
    const desktop = await workspaceWindow(app);
    await expect(prompt(desktop)).toBeVisible();
    // Each window has its own focus and navigation. Keep shared edits in order.
    const bothViewers = (check: (viewer: Page) => Promise<void>) =>
      Promise.all([desktop, web].map(check));
    await bothViewers(async (viewer) => {
      const settings = viewer.getByRole("button", { name: "Settings", exact: true });
      const usage = viewer.getByRole("button", { name: "Usage", exact: true });
      const hint = viewer.getByRole("tooltip");
      await settings.hover();
      await expect(hint).toHaveText("Open settings");
      await hint.hover();
      await expect(hint).toBeVisible();
      await viewer.keyboard.press("Escape");
      await expect(hint).toHaveCount(0);
      await settings.focus();
      await viewer.keyboard.press("Tab");
      await expect(viewer.getByRole("button", { name: "Archived", exact: true })).toBeFocused();
      await expect(hint).toHaveText("Archived");
      await viewer.keyboard.press("Tab");
      await expect(usage).toBeFocused();
      await expect(hint).toHaveText("View usage");
      await viewer.keyboard.press("Escape");
      await expect(hint).toHaveCount(0);
      await expect(usage).toBeFocused();
      const send = viewer.getByRole("button", { name: "Send message" });
      await expect(send).toBeDisabled();
      await send.hover();
      await expect(hint).toHaveText("Send message");
    });
    await web.keyboard.press("Control+,");
    await web.getByRole("button", { name: "Backups & reset", exact: true }).click();
    await expect(web.getByText(/Manage backups in the desktop app/)).toBeVisible();
    await expect(web.getByRole("button", { name: "Export backup" })).toHaveCount(0);
    await web.getByRole("button", { name: "Threads", exact: true }).click();
    const recovery = web.locator("#auto-resume");
    await expect(recovery).toBeChecked();
    await recovery.click();
    await desktop.keyboard.press("Control+Comma");
    await desktop.getByRole("button", { name: "Threads", exact: true }).click();
    await expect(desktop.locator("#auto-resume")).not.toBeChecked();
    await desktop.locator("#auto-resume").click();
    await expect(recovery).toBeChecked();
    await bothViewers((v) => v.getByRole("button", { name: "General", exact: true }).click());
    await desktop.getByRole("radio", { name: "Light", exact: true }).click();
    await expect(web.getByRole("radio", { name: "Light", exact: true })).toBeChecked();
    await web.getByRole("radio", { name: "Tuki", exact: true }).click();
    await bothViewers(async (viewer) => {
      await expect(viewer.getByRole("radio", { name: "Tuki", exact: true })).toBeChecked();
      await expect(viewer.locator("html")).toHaveAttribute("data-theme", "tuki");
    });
    await bothViewers((v) => v.getByRole("button", { name: "Lab", exact: true }).click());
    for (const name of ["Workflows", "Scheduled tasks", "Contexts"]) {
      await desktop.getByRole("switch", { name }).click();
      await expect(web.getByRole("switch", { name })).toBeChecked();
    }
    await desktop.keyboard.press("Escape");
    expect(await web.evaluate(() => window.tuki.backups)).toBeUndefined();
    await web.keyboard.press("Escape");
    await checkContexts(desktop, web, dir);
    await checkOrganization(desktop, web, dir);
    await desktop.getByRole("button", { name: "Scheduled tasks" }).click();
    await desktop.getByRole("button", { name: "New task" }).click();
    await desktop.getByLabel("Task name").fill("Review the workspace");
    await desktop.getByLabel("Prompt", { exact: true }).fill("review scheduled changes");
    await desktop.getByRole("button", { name: "Create task" }).click();
    await expect(desktop.getByText("Review the workspace", { exact: true })).toBeVisible();
    await web.getByRole("button", { name: "Scheduled tasks" }).click();
    await web.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(desktop.getByText("Paused", { exact: true })).toBeVisible();
    await desktop.getByRole("button", { name: "Workflows" }).click();
    await desktop.getByRole("region", { name: "Workflows" }).focus();
    await expect(desktop.getByRole("region", { name: "Workflows" })).toBeFocused();
    await desktop.getByRole("button", { name: "New workflow" }).click();
    await desktop.getByRole("button", { name: "JSON", exact: true }).click();
    await desktop.getByLabel("Template JSON").fill(
      JSON.stringify({
        name: "Cross-client review",
        trigger: { type: "manual" },
        steps: [{ id: "check", run: { type: "approval", question: "Ready for review?" } }],
      }),
    );
    await desktop.getByRole("checkbox", { name: /reviewed the steps/ }).check();
    await desktop.getByRole("button", { name: "Save template" }).click();
    await web.getByRole("button", { name: "Workflows" }).click();
    await web.getByRole("region", { name: "Workflows" }).focus();
    await expect(web.getByRole("region", { name: "Workflows" })).toBeFocused();
    await web.getByRole("button", { name: "Run now" }).click();
    await expect(desktop.getByText("Ready for review?", { exact: true })).toBeVisible();
    await web.keyboard.press("Control+Comma");
    await web.getByRole("button", { name: "Lab", exact: true }).click();
    const workflows = web.getByRole("switch", { name: "Workflows" });
    await workflows.click();
    await expect(web.getByRole("alert")).toContainText("Finish or cancel active workflows");
    await expect(workflows).toBeChecked();
    await web.getByRole("button", { name: "Backups & reset", exact: true }).click();
    await web.getByRole("button", { name: "Restore defaults" }).click();
    await expect(web.getByRole("alert")).toHaveCount(0);
    await web.getByRole("button", { name: "Reset settings" }).click();
    await expect(web.getByRole("alert")).toContainText("Finish or cancel active workflows");
    await web.getByRole("button", { name: "Lab", exact: true }).click();
    const lab = web.getByRole("region", { name: "Lab" });
    await expect(lab.getByRole("switch", { checked: true })).toHaveCount(3);
    await web.keyboard.press("Escape");
    await desktop.getByRole("button", { name: "Approve" }).click();
    await expect(web.locator(".workflow-steps")).toContainText("succeeded");
    await desktop.keyboard.press("Escape");
    await web.keyboard.press("Escape");
    await web.evaluate(async () => {
      const { root } = await window.tuki.projects();
      if (!root) throw new Error("Missing project root");
      await window.tuki.agents.account(
        { id: crypto.randomUUID(), workspace: root, provider: "claude", browserAccess: false },
        { type: "account", method: null, logout: false },
      );
    });
    // The first draft in checkContexts already prepared this session.
    const model = desktop.getByRole("button", { name: "Select model, Claude Code, Demo" });
    await expect(model).toBeVisible();
    await expect(model).toHaveAttribute("title", /Account authenticated$/);
    await web.route("https://models.dev/**", (route) => route.abort());
    await web.getByRole("button", { name: "Select model, Claude Code, Demo" }).click();
    await web.getByPlaceholder("Search models").fill("other");
    await web.getByRole("option", { name: "Other", exact: true }).click();
    await web
      .getByRole("dialog", { name: "Select model" })
      .getByRole("button", { name: "Done" })
      .click();
    await expect(
      desktop.getByRole("button", { name: "Select model, Claude Code, Other" }),
    ).toBeVisible();
    await bothViewers(async (viewer) => {
      await viewer.keyboard.press("Control+Comma");
      await viewer.getByRole("button", { name: "Threads", exact: true }).click();
      await expect(viewer.getByLabel(/for new threads/)).toHaveCount(0);
      await viewer.getByRole("button", { name: "Permissions", exact: true }).click();
      await expect(viewer.getByLabel(/for this session/)).toHaveCount(0);
      for (const tool of ["Browser control", "Workspace tools"])
        await expect(viewer.getByRole("switch", { name: tool + " for new threads" })).toBeChecked();
      await viewer.keyboard.press("Escape");
      await viewer.getByRole("button", { name: "Open thread sidebar" }).click();
    });
    const tools = web.getByLabel("Workspace tools for this session");
    const localTools = desktop.getByLabel("Workspace tools for this session");
    await expect(localTools).toBeEnabled();
    await expect(localTools).not.toBeChecked();
    await localTools.click();
    await expect(tools).toBeChecked();
    await tools.click();
    await expect(localTools).not.toBeChecked();
    await tools.click();
    await expect(localTools).toBeChecked();
    await bothViewers(async (viewer) => {
      await viewer.keyboard.press("Control+Comma");
      await viewer.getByRole("button", { name: "Permissions", exact: true }).click();
    });
    const defaults = web.getByLabel("Workspace tools for new threads");
    await expect(defaults).toBeChecked();
    await defaults.click();
    await expect(desktop.getByLabel("Workspace tools for new threads")).not.toBeChecked();
    await bothViewers(async (viewer) => {
      await viewer.keyboard.press("Escape");
      await expect(viewer.getByLabel("Workspace tools for this session")).toBeChecked();
      await viewer.getByRole("button", { name: "Close thread sidebar" }).click();
    });
    await prompt(desktop).fill(
      "tuki:" +
        JSON.stringify({
          name: "tuki_theme_set",
          arguments: { theme: "lagoon", colors: { accent: "#36caee" } },
        }),
    );
    await prompt(desktop).press("Enter");
    await bothViewers(async (viewer) => {
      await expect(viewer.locator("html")).toHaveAttribute("data-theme", "lagoon");
      await expect(viewer.locator("html")).toHaveCSS("--accent", "#36caee");
    });
    await checkPromptTools(desktop, web, unsigned);
    await unsigned.close();
    await prompt(web).fill("Back up this draft");
    await expect(prompt(desktop)).toHaveValue("Back up this draft");
    const backup = join(dir, "shared.tuki");
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
    }, backup);
    await desktop.keyboard.press("Control+,");
    await desktop.getByRole("button", { name: "Backups & reset", exact: true }).click();
    await desktop.getByRole("button", { name: "Export backup" }).click();
    await expect(desktop.getByText("Backup saved to " + backup)).toBeVisible();
    const saved = await readFile(backup, "utf8");
    expect(saved).toContain("Back up this draft");
    expect(saved).toContain("#36caee");
    expect(saved).not.toContain("workspaceTools");
    expect(saved).not.toContain("authenticated");
    await desktop.keyboard.press("Escape");
    await prompt(desktop).fill("approval");
    await prompt(desktop).press("Enter");
    await expect(web.getByRole("button", { name: "Allow once" })).toBeVisible();
    await app.close();
    app = undefined;
    await web.reload();
    await web.getByRole("button", { name: "Allow once" }).click();
    await expect(web.getByText("Permission: once")).toBeVisible();
    await prompt(web).fill("continue here");
    await prompt(web).press("Enter");
    await expect(web.getByText("Received: continue here")).toBeVisible();
    await web.reload();
    await expect(web.getByText("Received: continue here")).toHaveCount(1);
    const result = await web.evaluate(async () => {
      const { root } = await window.tuki.projects();
      if (!root) throw new Error("Missing project root");
      return window.tuki.workspace.query(root, { type: "document", path: "example.txt" });
    });
    expect(result).toMatchObject({ type: "document", text: "a shared file" });
    await prompt(web).fill("/side Persist this question");
    await prompt(web).press("Enter");
    const aside = web.locator(".side-view");
    await expect(aside.locator(".message.agent")).toContainText("user: continue here");
    await expect(aside.getByRole("button", { name: "Add to chat" })).toBeEnabled();
    await expect(web.locator(".center")).not.toContainText("Persist this question");
    const agent = web.locator(".center").getByRole("button", { name: "Select model" });
    await prompt(web).fill("Continue after restart");
    await agent.click();
    await web.getByRole("option", { name: "Codex", exact: true }).click();
    await expect(agent).toHaveAccessibleName(/Codex/);
    await web.close();
    await stop();
    await start();
    const fresh = await browser.newPage();
    await openLocalRenderer(fresh, data);
    await expect(fresh.locator("html")).toHaveAttribute("data-theme", "lagoon");
    await fresh.keyboard.press("Control+Comma");
    await fresh.getByRole("button", { name: "Permissions" }).click();
    await expect(fresh.getByLabel("Workspace tools for this session")).toHaveCount(0);
    await expect(fresh.getByLabel("Workspace tools for new threads")).not.toBeChecked();
    await fresh.keyboard.press("Escape");
    await fresh.getByRole("button", { name: "Open thread sidebar" }).click();
    await expect(fresh.getByLabel("Workspace tools for this session")).toBeDisabled();
    await expect(fresh.getByText("Permission: once")).toHaveCount(1);
    await expect(fresh.getByText("Received: continue here")).toHaveCount(1);
    await expect(fresh.getByRole("button", { name: "Select model" })).toHaveAccessibleName(/Codex/);
    await expect(prompt(fresh)).toHaveValue("Continue after restart");
    await fresh.getByRole("button", { name: "Side chats", exact: true }).click();
    await fresh.getByRole("menuitem", { name: "Persist this question" }).click();
    await expect(fresh.locator(".side-view .message.agent")).toContainText("Persist this question");
    await expect(fresh.locator(".center .message.user")).toHaveCount(3);
    const sideAgent = fresh.locator(".side-view").getByRole("button", { name: "Select model" });
    await expect(sideAgent).toHaveAccessibleName(/Claude Code/);
    await expect(sideAgent).toHaveAttribute("title", /Account authenticated$/);
    await fresh.setViewportSize({ width: 390, height: 780 });
    await expect(fresh.getByRole("textbox", { name: "Side message" })).toBeInViewport({
      ratio: 0.9,
    });
    await fresh.getByRole("button", { name: "Close panel" }).click();
    await expect(prompt(fresh)).toBeVisible();
    await prompt(fresh).press("Enter");
    const reply = fresh.locator(".center .message.agent").last();
    await expect(reply).toContainText(/Received: continue here.*Continue after restart/s);
    await expect(reply).not.toContainText("Persist this question");
    await expect(fresh.locator(".center .message.user .bubble").last()).toHaveText(
      "Continue after restart",
    );
    await fresh.keyboard.press("Control+k");
    await fresh.getByRole("combobox", { name: "Commands and threads" }).fill("Scheduled tasks");
    await fresh.getByRole("option", { name: /Scheduled tasks/ }).click();
    await expect(fresh.getByRole("heading", { name: "Scheduled tasks" })).toBeInViewport({
      ratio: 1,
    });
    await expect(fresh.getByText("Review the workspace", { exact: true })).toBeVisible();
    await expect(fresh.getByText("Paused", { exact: true })).toBeVisible();
    await fresh.getByRole("button", { name: "Run now" }).click();
    await fresh.getByRole("button", { name: /Last run|Running/ }).click();
    await expect(fresh.getByText("Received: review scheduled changes")).toBeVisible();
    await fresh.keyboard.press("Control+k");
    await fresh.getByRole("combobox", { name: "Commands and threads" }).fill("Workflows");
    await fresh.getByRole("option", { name: /Workflows/ }).click();
    await expect(fresh.getByRole("heading", { name: "Workflows" })).toBeInViewport({ ratio: 1 });
    await expect(fresh.getByText("Cross-client review", { exact: true })).toBeVisible();
    await expect(fresh.locator(".workflow-steps")).toContainText("succeeded");
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    await browser?.close();
    await stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 8 });
  }
});

async function checkOrganization(desktop: Page, web: Page, dir: string) {
  const choose = async (page: Page, group: string, name: string) => {
    // Each viewer moves the row independently. Focus it only in its new section.
    const row = page
      .getByRole("navigation", { name: group, exact: true })
      .locator(".thread-line[data-active=true]");
    await row.locator(".thread-name").focus();
    const actions = row.locator(".thread-more");
    await actions.click({ timeout: 5000 });
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(actions).toBeFocused();
    await actions.press("Enter");
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  await choose(desktop, "Projects", "Settle");
  const review = desktop.getByRole("dialog");
  await expect(review).toContainText("Uncommitted changes");
  await review.getByRole("button", { name: "Settle anyway" }).click();
  await expect(review).toBeHidden();
  await web.getByRole("button", { name: "Settled", exact: true }).click();
  await choose(web, "Settled", "Reopen");
  await expect(desktop.getByRole("button", { name: "Settled", exact: true })).toHaveCount(0);
  await choose(web, "Projects", "Snooze…");
  await web.getByRole("button", { name: "In 1 hour", exact: true }).click();
  await desktop.getByRole("button", { name: "Snoozed", exact: true }).click();
  await choose(desktop, "Snoozed", "Wake now");
  await expect(web.getByRole("button", { name: "Snoozed", exact: true })).toHaveCount(0);

  await writeFile(join(dir, "sample.ts"), "first\nsecond");
  for (const [page, other] of [
    [desktop, web],
    [web, desktop],
  ] as const) {
    await prompt(page).fill("Review #12");
    await page.getByRole("option", { name: /Fix search/ }).click({ timeout: 6000 });
    const link = "Review https://github.com/example/project/pull/12 ";
    await expect(prompt(other)).toHaveValue(link);
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog");
    const search = dialog.getByRole("combobox");
    await search.fill("nonexistent-command-987");
    await expect(dialog.getByRole("status")).toHaveText("No matching commands or threads");
    await expect(
      dialog.getByRole("button", { name: "Search messages", exact: true }),
    ).toBeVisible();
    await expect(dialog.getByRole("listbox")).toHaveCount(0);
    await search.press("Enter");
    await expect(search).toBeFocused();
    await search.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("Control+p");
    await search.fill("missing-file-987");
    await expect(dialog.getByRole("status")).toHaveText("No matching files");
    await expect(dialog.getByRole("listbox")).toHaveCount(0);
    await search.fill("sample.ts");
    await expect(dialog.getByRole("status")).toHaveCount(0);
    await page.getByRole("option", { name: "sample.ts" }).click();
    const contents = page.locator(".cm-content");
    await contents.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.getByRole("button", { name: "Quote selection" }).click();
    await expect(prompt(other)).toHaveValue(link + "\n\nsample.ts:1-2\n> first\n> second\n");
    await page.getByRole("button", { name: "Close panel" }).click();
    await prompt(page).fill("");
    await expect(prompt(other)).toHaveValue("");
  }
}
