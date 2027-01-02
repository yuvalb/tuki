import { expectStoredText } from "../fixtures/stored-file.ts";
import { expect, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { openBrowserViewer, shownPath, test } from "../fixtures/scripted-workspace.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";

// A failure report only describes the desktop page. A trace also shows the phone.
test.use({ ignoreHTTPSErrors: true, localViewer: false, trace: "retain-on-failure" });
const prompt = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

test("browser pairing warns before its fixed deadline and explains expiry", async ({
  workspace,
  page,
}) => {
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await expect(desktop.getByText(/Browser access expires/)).toBeVisible();
    await button(page, "Thread options").click();
    await expect(page.getByText(/Browser access expires/)).toBeVisible();
    const db = new DatabaseSync(join(workspace.dir, "profile", "phones.sqlite3"));
    try {
      const result = db
        .prepare("UPDATE phones SET expires=? WHERE expires IS NOT NULL")
        .run(Date.now() + 12000);
      expect(result.changes).toBe(1);
    } finally {
      db.close();
    }
    await page.reload();
    await expect(
      page.getByRole("status").filter({ hasText: "Browser access expires" }),
    ).toBeVisible();
    await button(page, "Dismiss browser expiry warning").click();
    await page.reload();
    await expect(button(page, "Thread options")).toBeVisible();
    await expect(page.getByText(/Browser access expires/)).toHaveCount(0);
    await expect(button(page, "Dismiss browser expiry warning")).toHaveCount(0);
    await button(page, "Thread options").click();
    await expect(page.getByText(/Browser access expires/)).toHaveCount(1);
    await expect(page.getByText(/Get a fresh link from your computer/)).toBeVisible();
    await expect(button(page, "Settings")).toHaveCount(0);
    await expect(page.getByText("Browser access expired. Pair again to continue.")).toBeVisible({
      timeout: 16000,
    });
    await expect(page.getByText(/was revoked/)).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
  } finally {
    await close();
  }
});

test("a browser reconnecting after expiry explains why access ended", async ({
  workspace,
  page,
}) => {
  const { close } = await openPhone(workspace, page);
  try {
    const db = new DatabaseSync(join(workspace.dir, "profile", "phones.sqlite3"));
    const deadline = Date.now() + 6000;
    try {
      db.prepare("UPDATE phones SET expires=? WHERE expires IS NOT NULL").run(deadline);
    } finally {
      db.close();
    }
    await page.reload();
    await expect(
      page.getByRole("status").filter({ hasText: "Browser access expires" }),
    ).toBeVisible();
    await page.context().setOffline(true);
    await expect.poll(() => Date.now(), { timeout: 10000 }).toBeGreaterThan(deadline);
    await page.context().setOffline(false);
    await expect(page.getByText("Browser access expired. Pair again to continue.")).toBeVisible({
      timeout: 16000,
    });
  } finally {
    await page.context().setOffline(false);
    await close();
  }
});

test("a paired phone reads the open chat and shows unseen replies on the thread list", async ({
  workspace,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { desktop, close } = await openPhone(workspace, page);
  const gate = join(workspace.dir, ".hold-follow-up");
  try {
    await writeFile(gate, "");
    await prompt(desktop).fill("delayed follow-up");
    await prompt(desktop).press("Enter");
    await expect(page.locator(".composer .stop")).toBeVisible();
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await expect(button(desktop, "Pair a phone")).toBeVisible();
    await rm(gate);
    await expect(page.getByText("Received: delayed follow-up")).toBeVisible();
    await button(page, "Threads").click();
    const row = page.locator(".phone-threads button").filter({ hasText: "delayed follow-up" });
    await expect(row).toBeVisible();
    await expect(row.getByLabel("Unread")).toHaveCount(0);
    await row.click();
    await button(desktop, "Close settings").click();
    await writeFile(gate, "");
    await prompt(desktop).fill("delayed follow-up");
    await prompt(desktop).press("Enter");
    await expect(page.locator(".composer .stop")).toBeVisible();
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await button(page, "Threads").click();
    await expect(row).toContainText("Working");
    await rm(gate);
    await expect(row.getByLabel("Unread")).toBeVisible();
    await row.click();
    await expect(page.getByText("Received: delayed follow-up")).toHaveCount(2);
    await button(page, "Threads").click();
    await expect(row.getByLabel("Unread")).toHaveCount(0);
  } finally {
    await close();
  }
});

test("paired tablet keeps threads beside the chat across rotation and resize", async ({
  workspace,
  page,
}) => {
  await page.setViewportSize({ width: 810, height: 1080 });
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await prompt(desktop).fill("Garden map");
    await prompt(desktop).press("Enter");
    await expect(page.getByText("Received: Garden map")).toBeVisible();
    const list = page.getByRole("navigation", { name: "Threads" });
    await prompt(page).fill("Keep this draft");
    for (const [width, height] of [
      [810, 1080],
      [1080, 810],
      [768, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(list).toBeInViewport();
      const box = (await list.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual((await prompt(page).boundingBox())!.x);
      await expect(prompt(page)).toHaveValue("Keep this draft");
      await expect(button(page, "Settings")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await button(page, "New thread").click();
    await expect(prompt(page)).toHaveValue("");
    await list.getByRole("button", { name: /Garden map/ }).click();
    await expect(prompt(page)).toHaveValue("Keep this draft");
    await button(page, "Threads").click();
    await expect(list).toBeHidden();
    await button(page, "Threads").click();
    await expect(list).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(list).toBeHidden();
    await button(page, "Threads").click();
    await expect(prompt(page)).toBeHidden();
    await page.setViewportSize({ width: 810, height: 1080 });
    await expect(prompt(page)).toBeVisible();
    await expect(list).toBeVisible();
  } finally {
    await close();
  }
});

test("Threads reveals a matching side chat under its parent and reopens its own draft", async ({
  workspace,
  page,
  browser,
}) => {
  const phone = await browser.newPage({
    ignoreHTTPSErrors: true,
    hasTouch: true,
    viewport: { width: 320, height: 720 },
  });
  const { close } = await openPhone(workspace, phone);
  try {
    await openBrowserViewer(page, join(workspace.dir, "profile"));
    await prompt(page).fill("Coastal walk");
    await prompt(page).press("Enter");
    await expect(page.getByText("Received: Coastal walk", { exact: true })).toBeVisible();
    await button(page, "Side chats").click();
    await page.getByRole("menuitem", { name: /New side chat/ }).click();
    const side = page.getByRole("textbox", { name: "Side message" });
    await side.fill("Tide times");
    await side.press("Enter");
    await expect(page.getByRole("tab", { name: "Tide times" })).toBeVisible();
    await side.fill("Check Sunday too.");
    await button(phone, "Threads").tap();
    const group = phone.getByRole("group", { name: "Side chats for Coastal walk" });
    const child = group.getByText("Tide times", { exact: true });
    await expect(child).toBeInViewport();
    await button(phone, "Side chats for Coastal walk (1)").tap();
    await expect(child).toBeHidden();
    await phone.getByRole("searchbox", { name: "Search threads" }).fill("Tide");
    await expect(
      phone.locator(".phone-threads").getByText("Coastal walk", { exact: true }),
    ).toBeVisible();
    await expect(child).toBeInViewport();
    await child.tap();
    await expect(phone.locator(".phone-title")).toContainText("Coastal walk");
    await expect(prompt(phone)).toHaveValue("Check Sunday too.");
    await button(phone, "Threads").tap();
    await phone.locator(".phone-threads").getByText("Coastal walk", { exact: true }).tap();
    await expect(prompt(phone)).toHaveValue("");
    await expect(phone.getByText("Received: Coastal walk", { exact: true })).toBeVisible();
  } finally {
    await phone.close();
    await close();
  }
});

test("a disconnected phone cannot answer a pending approval", async ({ workspace, page }) => {
  let offline = false;
  let drop = () => {};
  await page.routeWebSocket("**/client", (socket) => {
    if (offline) return void socket.close();
    socket.connectToServer();
    drop = () => void socket.close();
  });
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await prompt(desktop).fill("approval");
    await prompt(desktop).press("Enter");
    const allow = button(page, "Allow once");
    await expect(allow).toBeVisible();
    offline = true;
    drop();
    await expect(page.getByText(/Disconnected.*Reconnecting/)).toBeVisible();
    for (const label of ["Allow once", "Deny", "Cancel request"])
      await expect(button(page, label)).toBeDisabled();
    await expect(page.locator(".approval")).toContainText("Wait for reconnection");
    offline = false;
    await expect(allow).toBeEnabled();
    await button(desktop, "Deny").click();
    await expect(page.getByText("Permission: deny")).toBeVisible();
    await expect(allow).toHaveCount(0);
  } finally {
    await close();
  }
});

test("a lost approval reply stays unconfirmed and is never repeated", async ({
  workspace,
  page,
}) => {
  let attempts = 0;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      if (JSON.parse(String(message)).command?.action?.type === "respond") {
        attempts++;
        void socket.close();
      } else server.send(message);
    });
  });
  const { desktop, close } = await openPhone(workspace, page);
  try {
    await prompt(desktop).fill("approval");
    await prompt(desktop).press("Enter");
    await button(page, "Allow once").click();
    await expect(page.getByText(/Delivery unconfirmed/)).toBeVisible();
    await expect(button(page, "Deny")).toBeEnabled();
    await button(desktop, "Deny").click();
    await expect(page.getByText("Permission: deny")).toBeVisible();
    expect(attempts).toBe(1);
  } finally {
    await close();
  }
});

for (const scenario of ["pick a route", "unnamed route"])
  test("a phone must confirm skipping a question: " + scenario, async ({ workspace, page }) => {
    await page.setViewportSize({ width: 390, height: 660 });
    const { desktop, close } = await openPhone(workspace, page);
    try {
      await prompt(desktop).fill(scenario);
      await prompt(desktop).press("Enter");
      await page.getByRole("radio", { name: "Spring" }).check();
      await button(page, "Send answers").click();
      await expect(page.getByText("1 of 2 answered")).toBeInViewport();
      await expect(button(desktop, "Send answers")).toBeVisible();
      await expect(page.getByText("Which route?")).toBeInViewport();
      await page.getByRole("radio", { name: "Lake" }).check();
      await expect(page.getByText("2 of 2 answered")).toBeVisible();
      await page
        .getByRole("group", { name: "Which route?" })
        .getByRole("radio", { name: "Skip this question" })
        .check();
      await button(page, "Send answers").click();
      await button(page, "Skip 1 and send").click();
      await expect(desktop.getByText('Report accept {"question_0":"Spring"}')).toBeVisible();
    } finally {
      await close();
    }
  });

test.describe("New thread on a narrow phone", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 640 } });

  test("a paired phone follows project defaults in a new worktree", async ({
    workspace,
    context,
  }) => {
    const phone = await context.newPage();
    const root = join(workspace.dir, "Orchard");
    await mkdir(root);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
    git("init", "-q");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "base",
    );
    const { desktop, close } = await openPhone(
      { open: (script, options) => workspace.open(script, { ...options, TUKI_TEST_EFFORT: "1" }) },
      phone,
    );
    try {
      await desktop.evaluate(async (root) => {
        const remote = window.tuki.remote;
        await remote.request({ type: "addRoot", root });
        await remote.request({
          type: "setProjectProvider",
          root,
          provider: "claude",
          model: "other",
        });
        await remote.request({
          type: "setThreadDefaults",
          root,
          expected: {},
          defaults: { checkout: "worktree", effort: { provider: "claude", value: "high" } },
        });
      }, root);
      await button(phone, "Threads").tap();
      await phone
        .getByRole("combobox", { name: "New thread in project" })
        .selectOption({ label: "Orchard" });
      await expect(phone.getByText("New worktree", { exact: true })).toBeInViewport();
      await expect(phone.getByLabel("New worktree branch")).toHaveCount(0);
      await prompt(phone).fill("show new thread settings");
      const allow = (enabled: boolean) =>
        desktop.evaluate(
          async ({ root, enabled }) => {
            const defaults = {
              checkout: "worktree",
              effort: { provider: "claude", value: "high" },
            } as const;
            await window.tuki.remote.request({
              type: "setThreadDefaults",
              root,
              expected: enabled ? {} : defaults,
              defaults: enabled ? defaults : {},
            });
          },
          { root, enabled },
        );
      await allow(false);
      await button(phone, "Send message").tap();
      await expect(
        phone.getByRole("alert").filter({ hasText: "Review the current draft" }),
      ).toBeVisible();
      await expect(prompt(phone)).toHaveValue("show new thread settings");
      expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
      await allow(true);
      await button(phone, "Send message").tap();
      await expect(phone.locator(".message.agent").last()).toContainText('["other","high"]');
      expect(git("worktree", "list", "--porcelain")).toContain(
        "refs/heads/show-new-thread-settings-",
      );
    } finally {
      await close();
    }
  });

  test("a companion keeps side commands and attachments out of the main chat", async ({
    workspace,
    page: web,
    context,
  }) => {
    const phone = await context.newPage();
    const log = join(workspace.dir, "prompts");
    const { desktop, close } = await openPhone(
      {
        open: (_, options) =>
          workspace.open("suggestions.ts", { ...options, TUKI_TEST_SUGGESTIONS: log }),
      },
      phone,
    );
    try {
      await openBrowserViewer(web, join(workspace.dir, "profile"));
      const prompts = async () =>
        (await readFile(log, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line).prompt);
      const send = button(phone, "Send message");
      const notice = phone.getByRole("status").filter({ hasText: "side chat" });
      const shared = async (draft: string) => {
        for (const viewer of [desktop, web, phone]) await expect(prompt(viewer)).toHaveValue(draft);
      };
      await prompt(desktop).fill("offer");
      await prompt(desktop).press("Enter");
      await button(desktop, "More suggestions").click();
      const suggestion = "/side Another choice";
      await desktop.getByRole("menuitem", { name: suggestion, exact: true }).click();
      await shared(suggestion);
      await send.tap();
      await shared("");
      await expect
        .poll(prompts)
        .toEqual([[{ type: "text", text: "offer" }], [{ type: "text", text: suggestion }]]);

      for (const draft of ["  /side Confirm sunset  ", "/btw", "/btw Review the map"]) {
        await prompt(desktop).fill(draft);
        await shared(draft);
        await expect(notice).toBeInViewport();
        await expect(send).toBeDisabled();
        await prompt(phone).press("Control+Enter");
        await shared(draft);
      }
      const text = "Notes for map.txt";
      await desktop.locator('input[type="file"]').setInputFiles({
        name: "map.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(text),
      });
      await expect(button(phone, "Remove attachment, map.txt")).toBeVisible();
      await button(desktop, "Send message").click();
      await expect(desktop.getByText(/Open a side chat and attach files there/)).toBeVisible();
      await expect(notice).toContainText("attach");
      await expect(send).toBeDisabled();
      await prompt(phone).press("Control+Enter");
      await shared("/btw Review the map");
      for (const viewer of [desktop, web, phone]) {
        await expect(button(viewer, "Remove attachment, map.txt")).toBeVisible();
        await expect(viewer.locator(".message.user")).toHaveCount(2);
      }
      expect(await prompts()).toHaveLength(2);

      await prompt(phone).fill("Review the map");
      await expect(notice).toHaveCount(0);
      await send.tap();
      await shared("");
      await expect.poll(async () => (await prompts()).length).toBe(3);
      expect((await prompts())[2]).toEqual([
        { type: "text", text: "Review the map" },
        expect.objectContaining({ type: "text" }),
      ]);
      await expectStoredText((await prompts())[2][1], "map.txt", text);
      const command = "/sidebar Show /btw examples";
      await prompt(phone).fill(command);
      await send.tap();
      await shared("");
      await expect
        .poll(async () => (await prompts())[3])
        .toEqual([{ type: "text", text: command }]);
    } finally {
      await phone.close();
      await close();
    }
  });

  test("a touch suggestion wraps and inserts an editable draft for both viewers", async ({
    workspace,
    page,
  }) => {
    const log = join(workspace.dir, "prompts");
    const { desktop, close } = await openPhone(
      {
        open: (_, options) =>
          workspace.open("suggestions.ts", { ...options, TUKI_TEST_SUGGESTIONS: log }),
      },
      page,
    );
    try {
      await prompt(desktop).fill("subtitle");
      await prompt(desktop).press("Enter");
      const offer = "Regenerate demo.html with the new subtitle.";
      const insert = button(page, "Insert suggestion: " + offer);
      for (const width of [430, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(insert).toBeVisible();
        await expect(insert).toHaveText(offer);
        await expect(insert.locator("kbd")).toBeHidden();
        expect(
          await insert.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            const text = el.querySelector("bdi")!;
            return (
              rect.height >= 44 &&
              rect.width >= 44 &&
              rect.left >= 0 &&
              rect.right <= innerWidth &&
              text.scrollWidth <= text.clientWidth &&
              text.scrollHeight <= text.clientHeight &&
              text.getBoundingClientRect().right <=
                el.querySelector("svg")!.getBoundingClientRect().left
            );
          }),
        ).toBe(true);
      }
      await insert.tap();
      for (const viewer of [desktop, page]) await expect(prompt(viewer)).toHaveValue(offer);
      await expect(prompt(page)).toBeFocused();
      expect((await readFile(log, "utf8")).trim().split("\n")).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("paired threads distinguish same-name projects before sending and approving", async ({
    workspace,
    context,
  }) => {
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 320, height: 720 });
    const { desktop, close } = await openPhone(workspace, phone);
    const header = phone.locator(".phone-project small");
    const picker = phone.getByRole("combobox", { name: "New thread in project" });
    const approval = phone.getByRole("group", { name: "Approval required" });
    const regions = ["North", "South"];
    try {
      for (const region of regions) {
        const root = join(workspace.dir, region, "Orchard");
        await mkdir(root, { recursive: true });
        await writeFile(join(root, "index.html"), region + " apples");
        await desktop.evaluate(
          (root) => window.tuki.remote.request({ type: "addRoot", root }),
          root,
        );
      }
      for (const region of regions) {
        await button(phone, "Threads").tap();
        const label = region + " · Orchard";
        await expect(picker.getByRole("option", { name: label })).toHaveCount(1);
        await picker.selectOption({ label });
        await expect(header).toHaveText(label);
        await expect(phone.locator(".welcome h1")).toHaveText(label);
        await prompt(phone).fill("read project file");
        await button(phone, "Send message").tap();
        await expect(approval).toContainText("Read index.html");
        await expect(approval).toHaveAccessibleDescription(label);
        await expect(approval.getByText(label, { exact: true })).toBeInViewport();
      }
      await button(phone, "Threads").tap();
      const list = phone.getByRole("navigation", { name: "Threads" });
      const north = list.getByRole("button", { name: /read project file.*North · Orchard/ });
      const south = list.getByRole("button", { name: /read project file.*South · Orchard/ });
      await expect(south).toContainText("Needs attention");
      await north.tap();
      await expect(approval).toHaveAccessibleDescription("North · Orchard");
      await button(phone, "Allow once").tap();
      await expect(phone.getByText("North apples")).toBeVisible();
      await button(phone, "Threads").tap();
      await expect(south).toContainText("Needs attention");
      await south.tap();
      await expect(approval).toHaveAccessibleDescription("South · Orchard");

      // Renaming on desktop must update the open request without changing its target.
      await button(desktop, "Settings").click();
      await desktop.getByRole("button", { name: "Projects", exact: true }).click();
      const projects = desktop.getByRole("region", { name: "Projects" });
      const alias = "OrchardConservationAndRestorationPlanning";
      for (const region of regions) {
        const option = projects
          .locator(".project-rename")
          .and(desktop.getByTitle(new RegExp(region + "[\\\\/]Orchard$")));
        await option.click();
        await projects.getByRole("textbox", { name: "Display name" }).fill(alias);
        await projects.getByRole("button", { name: "Save changes" }).click();
        await expect(option).toContainText(alias);
        await expect(header).toHaveText(region === "North" ? "Orchard" : "South · " + alias);
      }
      await expect(approval).toHaveAccessibleDescription("South · " + alias);
      expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await phone.setViewportSize({ width: 768, height: 640 });
      await expect(list).toBeVisible();
      await expect(picker.getByRole("option", { name: "North · " + alias })).toHaveCount(1);
      await expect(
        list.getByRole("button", { name: /South · OrchardConservation/ }),
      ).toHaveAttribute("aria-current", "true");
      expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await button(phone, "Deny").tap();
      await expect(phone.getByText("Permission: deny")).toBeVisible();
      await expect(phone.getByText("South apples")).toHaveCount(0);
    } finally {
      await phone.close();
      await close();
    }
  });

  test("Previous thread follows visits on this phone", async ({ workspace, context }) => {
    const phone = await context.newPage();
    const { desktop, close } = await openPhone(workspace, phone);
    try {
      await prompt(phone).fill("Trail map");
      await button(phone, "Send message").tap();
      await expect(phone.locator(".message.agent").last()).toContainText("Received: Trail map");
      await prompt(phone).fill("Keep this draft");
      await button(phone, "Threads").tap();
      await button(phone, "New thread").tap();
      await expect(phone.locator(".phone-title strong")).toHaveText("New thread");
      await prompt(phone).fill("Bridge notes");
      await button(phone, "Send message").tap();
      await expect(phone.locator(".message.agent").last()).toContainText("Received: Bridge notes");
      await button(phone, "Thread options").tap();
      await button(phone, "Previous thread").tap();
      await expect(prompt(phone)).toHaveValue("Keep this draft");
      await button(desktop, "Thread menu").click();
      await expect(desktop.getByRole("menuitem", { name: "Rename thread" })).toBeVisible();
      await expect(desktop.getByRole("menuitem", { name: "Previous thread" })).toHaveCount(0);
    } finally {
      await phone.close();
      await close();
    }
  });

  test("the centered picker starts the first turn in the selected folder", async ({
    workspace,
    context,
  }) => {
    const phone = await context.newPage();
    const { desktop, close } = await openPhone(workspace, phone);
    try {
      const name = basename(workspace.dir);
      const alias = "Flight log";
      const header = phone.locator(".phone-title small");
      const picker = phone.locator(".welcome h1").getByRole("button");
      await expect(picker).toHaveAccessibleName(name);
      await picker.tap();
      await phone.getByRole("menuitemradio", { name: "No Project" }).tap();
      await expect(picker).toHaveAccessibleName("What’s on your mind?");
      await expect(header).toHaveText("No Project");

      await button(desktop, "Settings").click();
      await desktop.getByRole("button", { name: "Projects", exact: true }).click();
      const projects = desktop.getByRole("region", { name: "Projects" });
      await projects.locator(".project-rename").first().click();
      await projects.getByRole("textbox", { name: "Display name" }).fill(alias);
      await projects.locator(".icon-trigger").click();
      await desktop.getByRole("combobox", { name: "Search icons" }).fill("rocket");
      await desktop.getByRole("gridcell", { name: "Rocket", exact: true }).click();
      await desktop.getByRole("button", { name: "Done", exact: true }).click();
      await projects.getByRole("button", { name: "Save changes" }).click();
      await expect(projects.locator(".project-rename").first()).toContainText(alias);
      await desktop.keyboard.press("Escape");
      await expect(desktop.locator(".welcome h1")).toHaveText(alias);
      await expect(header).toHaveText("No Project");

      await picker.tap();
      await expect(phone.getByRole("menuitemradio", { name: "No Project" })).toBeChecked();
      const choice = phone.getByRole("menuitemradio", { name: alias, exact: true });
      await expect(choice).toHaveAttribute("title", workspace.dir);
      await expect(choice.locator(".lucide-rocket")).toBeVisible();
      await choice.tap();
      await expect(picker).toHaveAccessibleName(alias);
      await expect(header).toHaveText(alias);
      await expect(header.locator(".lucide-rocket")).toBeVisible();
      await expect(phone.locator(".welcome h1")).toHaveAttribute("title", workspace.dir);
      const branch = phone.locator(".welcome .parrot-branch");
      await expect(branch).toBeVisible();
      const art = (await branch.boundingBox())!;
      const composer = (await phone.locator(".composer").boundingBox())!;
      expect(Math.abs(art.x - composer.x)).toBeLessThanOrEqual(4);
      expect(art.x + art.width).toBeLessThanOrEqual(composer.x + composer.width / 2);
      const heading = (await phone.locator(".welcome h1").boundingBox())!;
      const scene = (await phone.locator(".welcome .parrot-scene").boundingBox())!;
      const grass = (await phone.locator(".prompt-grass").boundingBox())!;
      const above = scene.y - (heading.y + heading.height);
      const below = grass.y - (scene.y + scene.height);
      expect(above).toBeGreaterThan(0);
      expect(above).toBeCloseTo(below, 0);
      expect(grass.y + grass.height).toBeCloseTo(composer.y, 0);

      await prompt(phone).fill("show checkout");
      await button(phone, "Send message").tap();
      await expect(phone.locator(".message.agent .prose")).toHaveText(shownPath(workspace.dir));
      await expect(picker).toHaveCount(0);
      await expect(phone.locator(".prompt-grass")).toHaveCount(0);
      await expect(desktop.locator(".welcome h1")).toHaveText(alias);
      await expect(prompt(desktop)).toHaveValue("");
    } finally {
      await phone.close();
      await close();
    }
  });
});

test("starting the agent keeps Send under the user's finger", async ({ workspace, context }) => {
  await writeFile(join(workspace.dir, ".hold-session"), "");
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 780 });
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    const send = button(phone, "Send message");
    await expect(send).toBeVisible();
    // Hide the wrapping placeholder without starting the agent. Both drafts occupy one line.
    await prompt(phone).fill(" ");
    const idle = (await send.boundingBox())!;
    await prompt(phone).fill("Review this change");
    await button(phone, "Attach").click();
    const stop = phone.getByRole("menuitem", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    await phone.keyboard.press("Escape");
    await expect(stop).toHaveCount(0);
    await expect(button(phone, "Stop")).toHaveCount(0);
    await expect(phone.getByText(/^Starting Claude Code/)).toHaveCount(0);
    expect(await send.boundingBox()).toEqual(idle);
    await phone.mouse.click(idle.x + idle.width / 2, idle.y + idle.height / 2);
    for (const viewer of [phone, desktop]) {
      await expect(viewer.getByText("Thinking…", { exact: true })).toBeVisible();
      await expect(viewer.getByText(/^Starting Claude/)).toHaveCount(0);
      await expect(viewer.getByRole("region", { name: "Sending message" })).toContainText(
        "Review this change",
      );
      await expect(viewer.getByRole("region", { name: "Queued messages" })).toHaveCount(0);
    }
  } finally {
    await phone.close();
    await close();
  }
});

test("phone reviews a read-only diff, sends the remaining attachment and disconnects itself", async ({
  workspace,
  context,
}) => {
  const git = (...args: string[]) =>
    execFileSync("git", args, { windowsHide: true, cwd: workspace.dir, encoding: "utf8" });
  git("init", "-q");
  const file = join(workspace.dir, "notes.md");
  await writeFile(file, "Old route\n");
  git("add", "notes.md");
  await writeFile(file, "New route\n");
  const before = git("diff", "notes.md");
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 780 });
  await phone.addInitScript(() => {
    if (!Reflect.deleteProperty(Uint8Array.prototype, "toBase64"))
      throw new Error("Cannot simulate a browser without toBase64");
  });
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    await button(phone, "Changes").click();
    await expect(button(phone, "Commit staged")).toHaveCount(0);
    await expect(button(phone, "Stage notes.md")).toHaveCount(0);
    await phone.getByTitle("notes.md", { exact: true }).first().click();
    await expect(phone.locator(".ws-panel")).toContainText("New route");
    await expect(button(phone, "Stage notes.md")).toHaveCount(0);
    expect(git("diff", "notes.md")).toBe(before);
    await button(phone, "Back to chat").click();
    const files = ["one", "two"].map((name) => ({
      name: name + ".png",
      mimeType: "image/png",
      buffer: Buffer.from(name),
    }));
    await phone.locator('.composer input[type="file"]').setInputFiles(files);
    await expect(button(desktop, "Remove image, one.png")).toBeVisible();
    await expect(button(desktop, "Remove image, two.png")).toBeVisible();
    await expect(button(phone, "Share files")).toHaveCount(0);
    await button(phone, "Remove image, one.png").click();
    await expect(button(desktop, "Remove image, one.png")).toHaveCount(0);
    await expect(button(desktop, "Remove image, two.png")).toBeVisible();
    await prompt(phone).fill("check payload");
    await button(phone, "Send message").click();
    for (const viewer of [desktop, phone]) {
      await expect(viewer.locator(".message.agent").last()).toHaveText(/image\/png:dHdv/);
      await expect(viewer.getByRole("button", { name: /^Remove image/ })).toHaveCount(0);
    }
    await button(phone, "Thread options").click();
    await button(phone, "Disconnect this device").click();
    await button(phone, "Disconnect").click();
    await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await expect(desktop.getByText("No paired devices.")).toBeVisible();
    await phone.reload();
    await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
  } finally {
    await phone.close();
    await close();
  }
});

test("a paired browser recovers a pending approval after losing its first reload connection", async ({
  workspace,
  context,
}) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 780 });
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    await prompt(phone).fill("approval");
    await button(phone, "Send message").click();
    await expect(button(desktop, "Allow once")).toBeVisible();
    let attempts = 0;
    phone.on("websocket", (socket) => {
      if (new URL(socket.url()).pathname === "/client") attempts++;
    });
    await phone.addInitScript(() => {
      const Socket = window.WebSocket;
      window.WebSocket = class extends Socket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          window.WebSocket = Socket;
          this.addEventListener("open", () => this.close(), { once: true });
        }
      };
    });
    await phone.reload();
    await expect(button(phone, "Allow once")).toBeVisible();
    expect(attempts).toBe(2);
    await button(phone, "Allow once").click();
    for (const viewer of [desktop, phone])
      await expect(viewer.locator(".message.agent").last()).toContainText("Permission: once");
  } finally {
    await phone.close();
    await close();
  }
});

test("pair a browser, approve on the phone, reopen and revoke from desktop", async ({
  workspace,
  context,
  page: web,
}) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 780 });
  const { desktop, close, origin } = await openPhone(workspace, phone);
  try {
    await expect(prompt(phone)).toBeVisible();
    await expect(button(phone, "Terminal")).toHaveCount(0);
    expect(await phone.evaluate(() => document.cookie)).toBe("");
    const db = new DatabaseSync(join(workspace.dir, "profile", "phones.sqlite3"), {
      readOnly: true,
    });
    try {
      const expires = db.prepare("SELECT expires FROM phones").get()?.expires;
      expect(typeof expires).toBe("number");
      expect(await phone.evaluate(() => localStorage.length)).toBe(1);
      expect(
        await phone.evaluate(
          (deadline) => localStorage.getItem("tuki.browserExpiry") === deadline,
          String(expires),
        ),
      ).toBe(true);
    } finally {
      db.close();
    }
    const manifest = await phone.evaluate(async () =>
      (await fetch("/manifest.webmanifest")).json(),
    );
    expect(manifest.start_url).toBe("/");
    expect(manifest.display).toBe("standalone");
    for (const icon of manifest.icons)
      expect((await context.request.get(origin + icon.src)).ok()).toBe(true);
    await openBrowserViewer(web, join(workspace.dir, "profile"));
    await prompt(phone).fill("approval");
    await button(phone, "Send message").click();
    await expect(button(desktop, "Allow once")).toBeVisible();
    await expect(button(web, "Allow once")).toBeVisible();
    await phone.reload();
    await button(phone, "Allow once").click();
    for (const p of [desktop, web, phone])
      await expect(p.locator(".message.agent").last()).toContainText("Permission: once");
    await button(phone, "Thread options").click();
    await button(phone, "Disconnect this device").click();
    await button(phone, "Cancel").click();
    await expect(prompt(phone)).toBeVisible();
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    const companion = desktop.locator(".prefs-field").filter({ hasText: "Companion" });
    await companion.getByRole("button", { name: "Revoke" }).click();
    await button(desktop, "Cancel").first().click();
    await companion.getByRole("button", { name: "Revoke" }).click();
    await button(desktop, "Confirm revoke").click();
    await expect(companion).toHaveCount(0);
    await expect(desktop.getByText("Local workspace")).toBeVisible();
    await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await expect(prompt(phone)).toHaveCount(0);
    await expect(phone.getByText("Access was revoked. Pair again to continue.")).toBeVisible();
    expect(await phone.evaluate(() => localStorage.length)).toBe(0);
    await phone.reload();
    await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await expect(prompt(web)).toBeVisible();
  } finally {
    await phone.close();
    await close();
  }
});

test("a paired browser opts in explicitly and can disable Web Push after reload", async ({
  workspace,
  page,
}) => {
  await page.addInitScript(() => {
    class Alerts {
      static permission = "default";
      static requestPermission() {
        return Promise.resolve((Alerts.permission = "granted"));
      }
    }
    Object.assign(window, { Notification: Alerts });
    let subscription: object | null = null;
    // Exercise the real cookie, Rust settings and dialog without contacting a push provider.
    Object.defineProperty(navigator.serviceWorker, "getRegistration", {
      value: async () => ({
        active: true,
        pushManager: {
          getSubscription: async () => subscription,
          subscribe: async ({
            applicationServerKey,
            userVisibleOnly,
          }: PushSubscriptionOptionsInit) => {
            if (!userVisibleOnly || typeof applicationServerKey !== "string") throw new Error();
            const key = atob(applicationServerKey.replaceAll("-", "+").replaceAll("_", "/"));
            return (subscription = {
              options: {
                applicationServerKey: Uint8Array.from(key, (c) => c.charCodeAt(0)).buffer,
              },
              toJSON: () => ({
                endpoint: "https://web.push.apple.com/example-only",
                keys: {
                  p256dh: applicationServerKey,
                  auth: "AQEBAQEBAQEBAQEBAQEBAQ",
                },
              }),
              unsubscribe: async () => {
                subscription = null;
                return true;
              },
            });
          },
        },
      }),
    });
  });
  const { close } = await openPhone(workspace, page);
  try {
    const open = async () => {
      await button(page, "Thread options").click();
      await button(page, "Notifications").click();
    };
    await open();
    const enable = page.getByRole("switch", { name: "Notify this browser" });
    await expect(enable).toBeEnabled();
    await expect(enable).not.toBeChecked();
    expect(await page.evaluate(() => Notification.permission)).toBe("default");
    await enable.click();
    await expect(enable).toBeChecked();
    const finished = page.getByRole("switch", { name: "Finished turns" });
    await expect(finished).not.toBeChecked();
    await finished.click();
    await expect(finished).toBeChecked();
    await expect(button(page, "Private")).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await open();
    // This browser lost its local subscription. It can still remove the server registration.
    await button(page, "Remove registration").click();
    await expect(button(page, "Remove registration")).toHaveCount(0);
    await expect(enable).toBeEnabled();
    await expect(enable).not.toBeChecked();
  } finally {
    await close();
  }
});
