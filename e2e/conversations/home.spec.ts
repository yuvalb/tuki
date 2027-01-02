import { expect, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { openLinkedHost } from "@tuki/testing/linked-hosts";
import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, trace: "off" });

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const prompt = (page: Page) => page.getByRole("textbox", { name: "New prompt", exact: true });
const section = (page: Page, name: string) => page.locator(".home").getByRole("region", { name });
const headings = (page: Page) => page.locator(".home h2");
const home = (page: Page) => page.locator(".shortcuts").getByRole("button", { name: "Home" });

async function enable(page: Page) {
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  await page.getByRole("switch", { name: "Home", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Home", exact: true })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(message(page)).toBeVisible();
}
async function requestApproval(page: Page) {
  await message(page).fill("approval");
  await button(page, "Send message").click();
  await expect(button(page, "Allow once")).toBeVisible();
}

test("Home distinguishes same-name projects in rows and choices", async ({ workspace }) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  for (const parent of ["east", "west"]) {
    const path = join(workspace.dir, parent, "trails");
    await mkdir(path, { recursive: true });
    await desktop.evaluate((root) => window.tuki.remote.request({ type: "addRoot", root }), path);
    await expect(desktop.locator(".center .crumb span").first()).toHaveAttribute("title", path);
    await requestApproval(desktop);
  }
  await home(desktop).click();
  const waiting = section(desktop, "Needs attention");
  const choices = desktop.getByRole("combobox", { name: "Project", exact: true });
  for (const suffix of ["east", "west"]) {
    const label = "trails · " + suffix;
    await expect(waiting.getByText(label, { exact: true })).toBeVisible({ timeout: 3000 });
    await expect(choices.getByRole("option", { name: label, exact: true })).toHaveCount(1);
  }
});

test("Home follows a request answered elsewhere and opens prompts unsent", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  const project = basename(workspace.dir);
  await expect(home(desktop)).toHaveCount(0);
  await enable(desktop);
  await requestApproval(desktop);
  await button(desktop, "New project").click();
  await desktop.getByRole("textbox", { name: "Project name" }).fill("Notebook");
  await button(desktop, "Create project").click();
  await expect(desktop.locator(".center .crumb span")).toHaveText("Notebook");
  await requestApproval(desktop);

  await home(desktop).click();
  await expect(desktop.getByRole("heading", { name: "Home", exact: true })).toBeFocused();
  const waiting = section(desktop, "Needs attention").getByRole("button");
  await expect(waiting).toHaveCount(2);
  await expect(waiting).toContainText(["Notebook", project]);
  await expect(button(desktop, "Allow once")).toBeHidden();
  await prompt(desktop).fill("Compare the tide tables");

  // The web viewer answers from its own conversation. Home changes without a reload.
  await home(web).click();
  await section(web, "Needs attention").getByRole("button").filter({ hasText: "Notebook" }).click();
  await expect(web.locator(".center .crumb span")).toHaveText("Notebook");
  await button(web, "Allow once").click();
  await expect(waiting).toHaveCount(1);
  await expect(waiting).toContainText(project);
  await expect(section(desktop, "Recent work").getByRole("button").first()).toContainText(
    "Notebook",
  );
  await expect(prompt(desktop)).toHaveValue("Compare the tide tables");

  // A panel that fit beside the conversation must not cover it on a smaller screen.
  const original = web.viewportSize()!;
  await button(web, "Open thread sidebar").click();
  const details = web.getByRole("region", { name: "Thread details" });
  await expect(details).toBeVisible();
  await home(web).click();
  await web.setViewportSize({ width: 640, height: 720 });
  await section(web, "Recent work").getByRole("button").filter({ hasText: "Notebook" }).click();
  await expect(message(web)).toBeVisible();
  await expect(details).toBeHidden();
  await expect(web.locator(".center .crumb span")).toHaveText("Notebook");
  const saved = await web.evaluate(() => {
    const id = sessionStorage.getItem("lastThread")!;
    return JSON.parse(sessionStorage.getItem("panelTabs")!)[id];
  });
  expect(saved.tabs).toContain("details");
  await web.setViewportSize(original);

  // The open conversation has no selection change to leave Home with.
  await section(desktop, "Recent work").getByRole("button").first().click();
  await expect(message(desktop)).toBeVisible();
  await expect(message(desktop)).toBeFocused();
  await expect(desktop.locator(".center .crumb span")).toHaveText("Notebook");
  await home(desktop).click();
  await expect(prompt(desktop)).toHaveValue("Compare the tide tables");

  await desktop.getByRole("combobox", { name: "Project", exact: true }).selectOption(project);
  await prompt(desktop).press("Enter");
  await expect(message(desktop)).toHaveValue("Compare the tide tables");
  await expect(message(desktop)).toBeFocused();
  await expect(desktop.locator(".center .crumb span")).toHaveText(project);
  await expect(desktop.locator(".center .message.user")).toHaveCount(0);
  await expect(web.locator(".center .crumb span")).toHaveText("Notebook");
  await button(desktop, "Send message").click();
  await expect(desktop.locator(".center .message.user")).toHaveText([/Compare the tide tables/]);

  await home(desktop).click();
  await expect(prompt(desktop)).toHaveValue("");
  await desktop
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOption({ label: "No Project" });
  await prompt(desktop).fill("Plan a walk");
  await button(desktop, "Open thread").click();
  await expect(message(desktop)).toHaveValue("Plan a walk");
  await expect(desktop.locator(".center .crumb span")).toHaveText("No Project");
  await expect(desktop.locator(".center .message.user")).toHaveCount(0);
});

async function interruptOpening(web: Page, dropRequest: boolean) {
  const attempts: string[] = [];
  const intercepted = Promise.withResolvers<() => Promise<void>>();
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let silence = false;
    socket.onMessage((frame) => {
      const { command } = JSON.parse(String(frame));
      if (command?.type === "openHomeDraft") {
        attempts.push(command.requestId);
        if (attempts.length === 1) {
          silence = true;
          intercepted.resolve(() => socket.close({ code: 4001 }));
          if (dropRequest) return;
        }
      }
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (!silence) socket.send(frame);
    });
  });

  return { attempts, intercepted };
}

test("paired Home recovers the same No Project draft after losing the reply", async ({
  pairPhone,
  isolatedPhone: phone,
}) => {
  const { attempts } = await interruptOpening(phone, false);
  const { desktop } = await pairPhone(phone);

  await enable(desktop);
  await home(desktop).click();
  await button(phone, "Threads").tap();
  await button(phone, "Home").tap();
  await phone.getByRole("combobox", { name: "Project" }).selectOption("");
  await prompt(phone).fill("Check the ferry times");
  await button(phone, "Open thread").tap();
  const rows = section(desktop, "Recent work").getByRole("button");
  await expect(rows).toHaveCount(1);
  await rows.click();
  await expect(message(desktop)).toHaveValue("Check the ferry times");
  await message(desktop).fill("Keep the later ferry");
  await home(desktop).click();
  const retry = button(phone, "Retry opening");
  await expect(retry).toBeEnabled({ timeout: 25000 });
  await expect(prompt(phone)).toHaveValue("Check the ferry times");
  expect(attempts).toHaveLength(1);
  await phone.setViewportSize({ width: 320, height: 640 });
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await retry.tap();
  await expect(message(phone)).toHaveValue("Keep the later ferry");
  await expect(rows).toHaveCount(1);
  expect(attempts).toEqual([expect.any(String), attempts[0]]);
});

for (const loss of ["reply", "request", "stall"] as const) {
  test(`Home recovers a lost ${loss} without duplicating the prompt`, async ({
    page: web,
    workspace,
  }) => {
    const { attempts, intercepted } = await interruptOpening(web, loss === "request");
    const log = join(workspace.dir, "requests");
    const desktop = await workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
    await enable(desktop);
    await home(desktop).click();
    await button(web, "New project").click();
    await web.getByRole("textbox", { name: "Project name" }).fill("Orchard");
    await button(web, "Create project").click();
    await expect(web.locator(".center .crumb span")).toHaveText("Orchard");
    await home(web).click();
    const rows = section(desktop, "Recent work").getByRole("button");
    const text = "Map the orange grove";
    if (loss === "stall") await web.getByRole("combobox", { name: "Project" }).selectOption("");
    await prompt(web).fill(text);
    await button(web, "Open thread").click();
    const disconnect = await intercepted.promise;
    await expect(prompt(web)).toHaveAttribute("readonly", "");
    await expect(rows).toHaveCount(loss === "request" ? 0 : 1);
    if (loss !== "stall") await disconnect();
    else {
      await button(web, "Back to chat").click();
      await home(web).click();
    }
    await expect(web.locator(".home-prompt [role=alert]")).toContainText("couldn’t confirm", {
      timeout: 20000,
    });
    await expect(prompt(web)).toHaveValue(text);
    const retry = button(web, "Retry opening");
    await expect(retry).toBeEnabled();
    expect(attempts).toHaveLength(1);
    const selected = (page: Page) => page.evaluate(() => sessionStorage.getItem("lastThread"));
    if (loss !== "request") {
      await rows.click();
      await expect(message(desktop)).toHaveValue(text);
      await home(desktop).click();
    }
    const original = await selected(desktop);
    if (loss === "reply") {
      await prompt(web).fill(text + " tomorrow");
      await expect(button(web, "Open thread")).toBeEnabled();
      await expect(web.locator(".home-prompt small")).toContainText("separate draft");
      await prompt(web).fill(text);
    }
    await retry.click();
    await expect(message(web)).toHaveValue(text);
    await expect(rows).toHaveCount(1);
    if (loss !== "request") expect(await selected(web)).toBe(original);
    expect(attempts).toEqual([expect.any(String), attempts[0]]);
    await expect(web.locator(".center .message.user")).toHaveCount(0);
    expect(existsSync(log)).toBe(false);
  });
}

test("a late selection cannot focus another project's composer while opening a draft", async ({
  page: web,
  workspace,
}) => {
  const selection = Promise.withResolvers<() => void>();
  const creation = Promise.withResolvers<() => void>();
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let target: string | undefined;
    const held: (string | Buffer)[] = [];
    socket.onMessage((frame) => {
      const { command } = JSON.parse(String(frame));
      if (command?.action?.type === "selectThread") target = command.threadId;
      if (command?.type === "openHomeDraft") creation.resolve(() => server.send(frame));
      else server.send(frame);
    });
    server.onMessage((frame) => {
      if (held.length || (target && JSON.parse(String(frame)).view?.selected === target)) {
        held.push(frame);
        selection.resolve(() => {
          target = undefined;
          for (const message of held.splice(0)) socket.send(message);
        });
      } else socket.send(frame);
    });
  });
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await button(desktop, "New project").click();
  await desktop.getByRole("textbox", { name: "Project name" }).fill("Notebook");
  await button(desktop, "Create project").click();
  await expect(desktop.locator(".center .crumb span")).toHaveText("Notebook");
  await requestApproval(desktop);
  await home(web).click();
  const notebook = section(web, "Needs attention").getByRole("button", { name: /Notebook/ });
  await expect(notebook).toBeVisible();
  await notebook.click();
  const select = await selection.promise;
  await button(web, "Back to chat").click();
  await home(web).click();
  await prompt(web).fill("Plan the crossing");
  await button(web, "Open thread").click();
  const create = await creation.promise;
  select();
  await expect(notebook).toHaveAttribute("aria-current", "true");
  await expect(prompt(web)).toHaveValue("Plan the crossing");
  await expect(message(web)).toBeHidden();
  create();
  await expect(message(web)).toHaveValue("Plan the crossing");
  await expect(message(web)).toBeFocused();
  await expect(web.locator(".center .crumb span")).toHaveText(basename(workspace.dir));
  await expect(message(desktop)).toHaveValue("");
});

test("resuming the current conversation supersedes a draft still opening", async ({
  page: web,
  workspace,
}) => {
  const created = Promise.withResolvers<() => void>();
  const restored = Promise.withResolvers<void>();
  let original = "";
  let resumed = "";
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let opening = false;
    const held: (string | Buffer)[] = [];
    socket.onMessage((frame) => {
      const { command } = JSON.parse(String(frame));
      if (command?.type === "openHomeDraft") opening = true;
      if (opening && command?.action?.type === "selectThread") resumed = command.threadId;
      server.send(frame);
    });
    server.onMessage((frame) => {
      const selected = JSON.parse(String(frame)).view?.selected;
      if (resumed && selected === original) restored.resolve();
      if (!opening) return socket.send(frame);
      held.push(frame);
      if (selected && selected !== original) {
        created.resolve(() => {
          opening = false;
          for (const message of held) socket.send(message);
        });
      }
    });
  });
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await requestApproval(web);
  original = await web.evaluate(() => sessionStorage.getItem("lastThread")!);
  await home(web).click();
  await prompt(web).fill("Save for later");
  await button(web, "Open thread").click();
  const deliver = await created.promise;
  await section(web, "Needs attention").locator('button[aria-current="true"]').click();
  await expect.poll(() => resumed).toBe(original);
  deliver();
  await restored.promise;
  await expect(button(web, "Allow once")).toBeVisible();
  await expect(message(web)).toHaveValue("");
  await expect(web.evaluate(() => sessionStorage.getItem("lastThread"))).resolves.toBe(original);
});

test("Home keeps drafts on the chosen host through a switch and revocation", async ({
  workspace,
  page: web,
}) => {
  const studio = await openLinkedHost("studio", workspace.dir);
  try {
    await studio.owner.request({ type: "preferences", changes: { labHome: true } });
    const desktop = await workspace.open(peer, { TUKI_LINKED_HOSTS: "1" });
    await enable(desktop);
    const invitation = await studio.invite({ action: "inviteControl" });
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await desktop.getByLabel("This host’s name").fill("Desk");
    await button(desktop, "Save name").click();
    await desktop.getByLabel("Private host link").fill(invitation);
    await button(desktop, "Link host").click();
    await expect(button(desktop, "Unlink")).toBeVisible();
    await desktop.keyboard.press("Escape");
    for (const page of [desktop, web]) {
      await home(page).click();
      await prompt(page).fill("Local notes");
      const picker = page.getByRole("combobox", { name: "Active host" });
      if (page === desktop && (process.platform === "win32" || process.platform === "darwin")) {
        await expect(picker).toHaveCSS("app-region", "no-drag");
      }
      await picker.selectOption({ index: 1 });
      await expect(picker).not.toHaveValue("");
      await home(page).click();
      await expect(prompt(page)).toHaveValue("");
      await expect(button(page, "Customize Home")).toHaveCount(0);
    }
    await prompt(web).fill("Only at Studio");
    await button(web, "Open thread").click();
    await expect(message(web)).toHaveValue("Only at Studio");
    await expect(web.locator(".center .message.user")).toHaveCount(0);
    await expect
      .poll(() =>
        studio.owner.views.some((v) =>
          Object.values(v.threads ?? {}).some((row) => row?.draft === "Only at Studio"),
        ),
      )
      .toBe(true);
    await prompt(desktop).fill("Private to Studio");
    const [grant] = (await studio.manage({ action: "list" })).grants;
    await studio.manage({ action: "revoke", id: grant!.id });
    for (const page of [desktop, web]) {
      await expect(message(page)).toHaveValue("");
      await home(page).click();
      await expect(prompt(page)).toHaveValue("Local notes");
      await expect(button(page, "Customize Home")).toBeVisible();
    }
  } finally {
    await studio.dispose();
  }
});

test("a stale Home editor keeps edits for review and an untouched phone sends nothing", async ({
  page: web,
  pairPhone,
  isolatedPhone: phone,
}) => {
  let delayed = false;
  const held: (() => void)[] = [];
  const saves: unknown[] = [];
  await web.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const { changes } = JSON.parse(String(frame)).command ?? {};
      if (changes?.homeLayout) saves.push(changes.expectedHomeLayout);
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (delayed && !JSON.parse(String(frame)).error) held.push(() => socket.send(frame));
      else socket.send(frame);
    });
  });
  await phone.setViewportSize({ width: 320, height: 640 });
  let writes = 0;
  await phone.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (JSON.parse(String(frame)).command?.changes?.homeLayout) writes++;
      server.send(frame);
    });
  });
  const { desktop } = await pairPhone(phone);

  await enable(desktop);
  await home(desktop).click();
  await home(web).click();
  await button(phone, "Threads").tap();
  await button(phone, "Home").tap();
  await button(web, "Customize Home").press("Enter");
  await button(phone, "Customize Home").tap();
  await button(web, "Move New prompt down").press("Enter");
  delayed = true;
  await button(phone, "Hide Running").tap();
  await button(phone, "Done").tap();
  const hidden = ["New prompt", "Needs attention", "Recent work"];
  await expect(headings(desktop)).toHaveText(hidden);
  await button(web, "Done").press("Enter");
  const editor = web.getByRole("group", { name: "Customize Home" });
  await expect(editor.getByRole("alert")).toContainText("Home changed");
  await expect(editor).toBeFocused();
  expect(saves).toEqual([[]]);
  delayed = false;
  for (const deliver of held.splice(0)) deliver();
  await expect(editor.locator("li > span")).toHaveText([
    "Needs attention",
    "New prompt",
    "Running",
    "Recent work",
  ]);
  await expect(button(web, "Hide Running")).toBeVisible();
  await web.keyboard.press("Escape");
  await expect(button(web, "Customize Home")).toBeFocused();
  await expect(headings(web)).toHaveText(hidden);

  await button(phone, "Customize Home").tap();
  await button(desktop, "Customize Home").press("Enter");
  await button(desktop, "Show Running").press("Enter");
  await button(desktop, "Move Running down").press("Enter");
  await button(desktop, "Done").press("Enter");
  const reordered = [...hidden, "Running"];
  await expect(headings(web)).toHaveText(reordered);
  await button(phone, "Done").tap();
  for (const page of [phone, desktop, web]) await expect(headings(page)).toHaveText(reordered);
  expect(writes).toBe(1);
  await desktop.reload();
  await home(desktop).click();
  await expect(headings(desktop)).toHaveText(reordered);

  await button(phone, "Customize Home").tap();
  await button(phone, "Hide Recent work").tap();
  await button(desktop, "Customize Home").click();
  await button(desktop, "Move Running up").click();
  await button(desktop, "Done").click();
  await expect(headings(web).last()).toHaveText("Recent work");
  await button(phone, "Done").tap();
  await expect(phone.locator(".home").getByRole("alert")).toContainText("Home changed");
  await expect(button(phone, "Show Recent work")).toBeVisible();
  await button(phone, "Cancel").tap();
  await expect(headings(phone)).toHaveText([
    "New prompt",
    "Needs attention",
    "Running",
    "Recent work",
  ]);
});

test("a disconnected Home save keeps its original layout until an explicit retry", async ({
  workspace,
  page: web,
}) => {
  let attempts = 0;
  await web.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (JSON.parse(String(frame)).command?.changes?.homeLayout && ++attempts === 1) {
        void socket.close();
        return;
      }
      server.send(frame);
    });
  });
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await home(web).click();
  await button(web, "Customize Home").click();
  await button(web, "Hide Running").click();
  await button(web, "Done").click();
  const alert = web.locator(".home").getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(button(web, "Done")).toBeEnabled();
  await expect(button(web, "Show Running")).toBeVisible();
  await home(desktop).click();
  await button(desktop, "Customize Home").click();
  await button(desktop, "Move Running down").click();
  await button(desktop, "Done").click();
  await expect(headings(desktop).last()).toHaveText("Running");
  await button(web, "Back to chat").click();
  await home(web).click();
  await expect(button(web, "Show Running")).toBeVisible();
  expect(attempts).toBe(1);
  await button(web, "Done").click();
  await expect(alert).toContainText("Home changed");
  await button(web, "Cancel").click();
  await expect(headings(web).last()).toHaveText("Running");
  await button(web, "Customize Home").click();
  await button(web, "Hide Recent work").click();
  await button(web, "Done").click();
  await expect(headings(desktop)).toHaveText(["New prompt", "Needs attention", "Running"]);
  expect(attempts).toBe(3);
});

test("the arrangement follows a keyboard, a touch screen and a restart", async ({
  page: web,
  workspace,
  pairPhone,
  isolatedPhone: phone,
}) => {
  await phone.setViewportSize({ width: 320, height: 640 });
  const { desktop } = await pairPhone(phone);

  await button(phone, "Threads").tap();
  await expect(button(phone, "Home")).toHaveCount(0);
  await enable(desktop);
  await home(desktop).click();
  await expect(headings(desktop)).toHaveText([
    "New prompt",
    "Needs attention",
    "Running",
    "Recent work",
  ]);
  await button(desktop, "Customize Home").press("Enter");
  await expect(desktop.getByRole("group", { name: "Customize Home" })).toBeFocused();
  await desktop.keyboard.press("Tab");
  await expect(button(desktop, "Move New prompt down")).toBeFocused();
  await desktop.keyboard.press("Enter");
  await desktop.keyboard.press("Enter");
  await expect(desktop.locator(".home").getByRole("status")).toHaveText(
    "New prompt, position 3 of 4",
  );
  await button(desktop, "Hide Running").press("Space");
  await button(desktop, "Done").press("Enter");
  const arranged = ["Needs attention", "New prompt", "Recent work"];
  await expect(headings(desktop)).toHaveText(arranged);
  await expect(button(desktop, "Customize Home")).toBeFocused();

  await button(phone, "Home").tap();
  await expect(headings(phone)).toHaveText(arranged);
  await button(phone, "Customize Home").tap();
  await button(phone, "Move Recent work up").tap();
  await button(phone, "Show Running").tap();
  await button(phone, "Done").tap();
  const shared = ["Needs attention", "Running", "Recent work", "New prompt"];
  for (const page of [phone, desktop]) await expect(headings(page)).toHaveText(shared);

  // Tuki still starts in the last conversation. Home returns as it was arranged.
  for (const page of [desktop, web, phone]) {
    await page.reload();
    await expect(message(page)).toBeVisible();
    await expect(page.locator(".home")).toHaveCount(0);
  }
  await home(web).click();
  await expect(headings(web)).toHaveText(shared);
  await phone.close();
  await workspace.close();
  const reopened = await workspace.open(peer);
  await expect(reopened.locator(".home")).toHaveCount(0);
  await home(reopened).click();
  await expect(headings(reopened)).toHaveText(shared);
  await reopened.keyboard.press("Control+Comma");
  await reopened.getByRole("button", { name: "Lab", exact: true }).click();
  await reopened.getByRole("switch", { name: "Home", exact: true }).click();
  await reopened.keyboard.press("Escape");
  await expect(message(reopened)).toBeVisible();
  await expect(home(reopened)).toHaveCount(0);
});

test("Home and the palette keep drafts and skip unused projects", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  for (const name of ["Meadow", "Harbor"]) {
    await button(desktop, "New project").click();
    await desktop.getByRole("textbox", { name: "Project name" }).fill(name);
    await button(desktop, "Create project").click();
    await expect(desktop.locator(".center .crumb span")).toHaveText(name);
    if (name === "Meadow") await message(desktop).fill("Unsent field notes");
  }
  await home(desktop).click();
  const rows = section(desktop, "Recent work").getByRole("button");
  await expect(rows).toHaveText([/Meadow.*Draft/]);
  await button(desktop, "Back to chat").click();
  await expect(desktop.locator(".center .crumb span")).toHaveText("Harbor");
  await expect(message(desktop)).toHaveValue("");
  await web.keyboard.press("Control+k");
  const choices = web.locator('[cmdk-group][data-value="Threads"] [role=option]');
  await expect(choices).toHaveText([/Meadow.*Draft/]);
  await choices.click();
  await expect(message(web)).toHaveValue("Unsent field notes");
  await message(web).press("Enter");
  await expect(web.getByText("Received: Unsent field notes")).toBeVisible();
  await home(desktop).click();
  await expect(rows).toHaveText([/Unsent field notes.*Meadow/]);
  await expect(rows).not.toContainText("Draft");
});

test("workflow requests open the exact approval from project history, Home and desktop alerts", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Lab", exact: true }).click();
  await desktop.getByRole("switch", { name: "Workflows" }).click();
  await desktop.keyboard.press("Escape");
  await workspace.application.evaluate(({ Notification }) => {
    Notification.isSupported = () => true;
    const alerts: InstanceType<typeof Notification>[] = [];
    Reflect.set(globalThis, "workflowAlerts", alerts);
    Notification.prototype.show = function () {
      alerts.push(this);
    };
  });
  await desktop.evaluate(() => localStorage.setItem("tuki.notifications", "attention"));
  const alerts = () =>
    workspace.application.evaluate(() =>
      Reflect.get(globalThis, "workflowAlerts").map((alert: { body: string }) => alert.body),
    );
  const clickAlert = (index = 0) =>
    workspace.application.evaluate(({ BrowserWindow }, index) => {
      Reflect.get(globalThis, "workflowAlerts")[index].emit("click");
      if (BrowserWindow.getAllWindows().some((win) => win.isVisible() || win.isFocused()))
        throw new Error("An alert exposed the background workspace");
    }, index);
  await home(desktop).click();
  await button(web, "Workflows").click();
  for (const name of ["Map", "Trail"]) {
    await button(web, "New workflow").click();
    await button(web, "JSON").click();
    await web.getByLabel("Template JSON").fill(
      JSON.stringify({
        name,
        trigger: { type: "manual" },
        steps: [{ id: "decision", run: { type: "approval", question: "Approve " + name + "?" } }],
      }),
    );
    await web.getByRole("checkbox", { name: /reviewed the steps/ }).check();
    await button(web, "Save template").click();
    const row = web.locator(".schedule-row").filter({ hasText: name });
    await buttonIn(row, "Run now").click();
    await expect(row.locator(".workflow-gate")).toBeVisible();
  }
  await expect(workflowButton(desktop)).toHaveText("2");
  await expect
    .poll(alerts)
    .toEqual(["A workflow needs your attention.", "A workflow needs your attention."]);
  const requests = section(desktop, "Needs attention");
  await expect(requests.getByRole("button")).toHaveCount(2);
  const trail = desktop.locator(".automation-history").filter({ hasText: "Trail" });
  await trail.locator(".thread-name").first().click();
  await trail.getByRole("button", { name: "Review approval" }).click();
  const gate = (page: Page, name: string) =>
    page.locator(".workflow-gate").filter({ hasText: "Approve " + name + "?" });
  await expect(gate(desktop, "Trail")).toBeFocused();
  await button(desktop, "New workflow").click();
  const name = desktop.getByLabel("Workflow name");
  await name.fill("Keep my template");
  await clickAlert();
  await expect(gate(desktop, "Map")).toBeFocused();
  await expect(name).toHaveValue("Keep my template");
  await button(desktop, "Cancel").click();
  await button(desktop, "Discard changes").click();
  await expect(name).toHaveCount(0);
  await home(desktop).click();
  await requests.getByRole("button", { name: /Trail/ }).click();
  await expect(gate(desktop, "Trail")).toBeFocused();
  await home(desktop).click();
  await buttonIn(gate(web, "Trail"), "Approve").click();
  await expect(requests.getByRole("button")).toHaveText([/Map/]);
  await buttonIn(gate(web, "Map"), "Reject").click();
  await expect(requests).toHaveText("Nothing needs your attention.");
  await expect(workflowButton(desktop)).toHaveText("");
  await expect.poll(alerts).toHaveLength(2);
  // The old alert must not land on a later run of the same step.
  await buttonIn(web.locator(".schedule-row").filter({ hasText: "Trail" }), "Run now").click();
  await expect.poll(alerts).toHaveLength(3);
  await clickAlert(1);
  await expect(requests.getByRole("button")).toHaveText([/Trail/]);
  await clickAlert(2);
  await expect(gate(desktop, "Trail")).toBeFocused();
});

const workflowButton = (page: Page) =>
  page.locator(".shortcuts").getByRole("button", { name: /^Workflows/ });
const buttonIn = (row: import("@playwright/test").Locator, name: string) =>
  row.getByRole("button", { name, exact: true });

test("a late selection and invalid template cannot hide a workflow decision or its error", async ({
  workspace,
  page: web,
}) => {
  const selection = Promise.withResolvers<() => void>();
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let hold = false;
    let first = true;
    const held: (string | Buffer)[] = [];
    socket.onMessage((frame) => {
      const { id, command } = JSON.parse(String(frame));
      if (command?.type === "answerWorkflow")
        return socket.send(JSON.stringify({ id, error: "Review the updated run." }));
      if (first && command?.action?.type === "selectThread") {
        first = false;
        hold = true;
      }
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (!hold) return socket.send(frame);
      held.push(frame);
      if (JSON.parse(String(frame)).view?.selected)
        selection.resolve(() => {
          hold = false;
          for (const message of held) socket.send(message);
        });
    });
  });
  const desktop = await workspace.open(peer);
  await desktop.evaluate(async () => {
    const api = window.tuki.remote;
    const { root } = await window.tuki.projects();
    if (!root) throw new Error("Missing project root");
    await api.request({ type: "preferences", changes: { labWorkflows: true, labHome: true } });
    const flow = await api.request({
      type: "createWorkflow",
      root,
      definition: {
        name: "Survey",
        trigger: { type: "manual" },
        steps: [{ id: "review", run: { type: "approval", question: "Share the map?" } }],
      },
    });
    await api.request({
      type: "runWorkflow",
      target: { id: flow.id, root, revision: flow.revision },
    });
  });
  await button(desktop, "New project").click();
  await desktop.getByRole("textbox", { name: "Project name" }).fill("Ridge");
  await button(desktop, "Create project").click();
  await expect(desktop.locator(".center .crumb span")).toHaveText("Ridge");
  await requestApproval(desktop);
  await home(web).click();
  const requests = section(web, "Needs attention");
  await requests.getByRole("button", { name: /Ridge/ }).click();
  const deliver = await selection.promise;
  await requests.getByRole("button", { name: /Survey/ }).click();
  const question = web.locator(".workflow-gate");
  await expect(question).toBeFocused();
  deliver();
  await expect(web.locator(".sidebar .thread-name[aria-current=page]")).toContainText("approval");
  await expect(question).toBeFocused();
  await button(web, "New workflow").click();
  const name = web.getByLabel("Workflow name");
  await name.fill("");
  await expect(web.locator(".workflow-editor [role=alert]")).toBeVisible();
  const survey = web.locator(".automation-history").filter({ hasText: "Survey" });
  await survey.locator(".thread-name").first().click();
  await survey.getByRole("button", { name: "Review approval" }).click();
  await expect(question).toBeFocused();
  await button(web, "Approve").click();
  await expect(web.getByText("Review the updated run.")).toBeVisible();
  await name.fill("Keep my changes");
  await expect(web.getByText("Review the updated run.")).toBeVisible();
  await expect(name).toHaveValue("Keep my changes");
  await web
    .locator(".sidebar")
    .getByRole("button", { name: /Needs attention approval/ })
    .click();
  await expect(button(web, "Allow once")).toBeVisible();
});
