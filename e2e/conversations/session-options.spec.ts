import { type Page, expect } from "@playwright/test";
import { peersDir } from "@tuki/testing/paths";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

test("opening the app connects once and a confirmed account default survives restart without sending", async ({
  workspace,
  page,
}) => {
  const options = { TUKI_TEST_PREVIEW: "v1-catalog", TUKI_AUTO_CONNECT: "1" };
  const picker = (p: Page) => p.getByRole("button", { name: /^Select model,/ });
  const access = (p: Page) => p.getByRole("combobox", { name: "Access", exact: true });
  async function settings(p: Page) {
    await p.keyboard.press("Escape");
    await p.getByRole("button", { name: "Settings", exact: true }).click();
    await p.getByRole("button", { name: "Threads", exact: true }).click();
  }
  const requests = async () =>
    (await readFile(join(workspace.dir, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).method);
  const first = await workspace.open("session-options.ts", options);
  await expect(picker(first)).toHaveAccessibleName(/Basic/);
  await picker(first).click();
  await expect(first.getByRole("button", { name: "Set as default" })).toHaveCount(0);
  await access(first).selectOption({ label: "Full access" });
  await first.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(access(first)).toBeFocused();
  await access(first).selectOption({ label: "Full access" });
  await first.getByRole("button", { name: "Allow full access" }).click();
  await expect(access(first)).toHaveValue("bypassPermissions");
  await settings(first);
  const save = first.getByRole("button", { name: "Set as default" });
  await save.click();
  await first.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(save).toBeFocused();
  await save.click();
  await first.getByRole("button", { name: "Save default" }).click();
  await expect(first.getByRole("button", { name: /^Clear default for Claude Code/ })).toBeVisible();
  await expect(picker(page)).toHaveAccessibleName(/Full access/);
  expect((await requests()).filter((x) => x === "session/new")).toHaveLength(1);
  await workspace.close();
  const second = await workspace.open("session-options.ts", options);
  await expect(picker(second)).toHaveAccessibleName(/Basic/);
  await picker(second).click();
  await expect(access(second)).toHaveValue("plan");
  await second.keyboard.press("Escape");
  await second
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await expect(picker(second)).toHaveAccessibleName(/Full access/);
  await picker(second).click();
  await expect(access(second)).toHaveValue("bypassPermissions");
  await settings(second);
  await second.getByRole("button", { name: /^Clear default for Claude Code/ }).click();
  await expect(second.getByRole("button", { name: "Set as default" })).toBeVisible();
  await second.keyboard.press("Escape");
  await picker(second).click();
  await expect(access(second)).toHaveValue("bypassPermissions");
  await second.keyboard.press("Escape");
  await second
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await expect(picker(second)).toHaveAccessibleName(/Basic/);
  await picker(second).click();
  await expect(access(second)).toHaveValue("plan");
  expect(await requests()).not.toContain("session/prompt");
});

test("new local Claude threads request Auto without changing effort or sending", async ({
  workspace,
}) => {
  const options = { TUKI_TEST_PREVIEW: "v1-live-automatic", TUKI_AUTO_CONNECT: "1" };
  const first = await workspace.open("session-options.ts", options);
  await first.getByRole("button", { name: /^Select model, Claude Code, Basic/ }).click();
  await expect(first.getByRole("combobox", { name: "Access", exact: true })).toHaveValue("auto");
  await workspace.close();
  const page = await workspace.open("session-options.ts", options);
  await page.getByRole("button", { name: /^Select model, Claude Code, Basic/ }).click();
  await expect(page.getByRole("combobox", { name: "Access", exact: true })).toHaveValue("plan");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  const trigger = page.getByRole("button", { name: /^Select model, Claude Code, Basic/ });
  await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(trigger).toHaveCSS("border-width", "0px");
  await trigger.hover();
  await trigger.evaluate((button) => Promise.all(button.getAnimations().map((a) => a.finished)));
  await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await trigger.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveCSS("outline-style", "solid");
  await expect(trigger).toHaveCSS("outline-width", "2px");
  await trigger.press("Enter");
  const access = page.getByRole("combobox", { name: "Access", exact: true });
  await expect(access).toHaveValue("auto");
  await expect(page.getByRole("button", { name: "Set as default" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();
  await expect(trigger).toHaveText("Basic");
  await expect(trigger.locator(".agent-icon")).toBeVisible();
  await trigger.press("Space");
  await expect(access).toHaveValue("auto");
  await page.keyboard.press("Escape");
  const trace = (await readFile(join(workspace.dir, "requests.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((row) => JSON.parse(row));
  expect(
    trace
      .filter((row) => row.method === "session/set_config_option")
      .map((row) => [row.params.configId, row.params.value]),
  ).toEqual([
    ["mode", "auto"],
    ["mode", "auto"],
  ]);
  expect(trace.some((row) => row.method === "session/prompt")).toBe(false);
});

test("launch restores a saved session without inventing access choices or sending again", async ({
  workspace,
}) => {
  const options = { TUKI_AUTO_CONNECT: "1" };
  const first = await workspace.open("agent.ts", options);
  const prompt = first.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill("Remember the model");
  await prompt.press("Enter");
  await expect(first.getByText("Received: Remember the model")).toBeVisible();
  await expect(first.getByRole("button", { name: "Send message" })).toBeVisible();
  await workspace.close();
  const restored = await workspace.open("agent.ts", options);
  await restored.getByRole("button", { name: /^Select model,/ }).click();
  const menu = restored.getByRole("dialog", { name: "Select model" });
  await expect(menu.getByText("Access unavailable for this session")).toBeVisible();
  await expect(menu.getByRole("button", { name: "Set as default" })).toHaveCount(0);
  await expect(menu.getByRole("combobox", { name: "Access" })).toHaveCount(0);
  await expect(restored.locator(".message.user")).toHaveCount(1);
});

test("direct model changes keep the draft without a stale global warning", async ({
  workspace,
}) => {
  const editor = await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: "v1-catalog" });
  const prompt = editor.getByRole("textbox", { name: "Message", exact: true });
  const hold = join(workspace.dir, "hold-start");
  await editor.getByRole("button", { name: /^Select model,/ }).click();
  const menu = editor.getByRole("dialog", { name: "Select model" });
  await writeFile(hold, "");
  try {
    await menu.getByRole("option", { name: /Plus.*Claude Code/ }).click();
    await menu.getByRole("button", { name: "Done" }).click();
    await expect(editor.locator(".model-notice")).toHaveText("Applying Plus…");
    await prompt.fill("Verify task model");
    await prompt.press("Enter");
    await expect(editor.locator(".model-notice")).toHaveText("Applying Plus… Message not sent.");
    await expect(editor.locator(".composer .send")).toBeDisabled();
    await expect(prompt).toHaveValue("Verify task model");
  } finally {
    await unlink(hold);
  }
  await expect(editor.locator(".model-notice")).toHaveText("Plus ready. Press Enter to send.");
  const prompts = async () =>
    (await readFile(join(workspace.dir, "requests.jsonl"), "utf8"))
      .split("\n")
      .filter((line) => line && JSON.parse(line).method === "session/prompt");
  expect(await prompts()).toHaveLength(0);
  await expect(editor.locator(".composer .send")).toBeEnabled();
  await expect(editor.locator(".error-strip")).toHaveCount(0);
  await expect(prompt).toHaveValue("Verify task model");
  await prompt.press("Enter");
  await expect(editor.getByText("Running plus")).toBeVisible();
  expect(await prompts()).toHaveLength(1);
  await expect(editor.locator(".model-notice")).toHaveCount(0);
  await editor
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await expect(editor.getByText("Running plus")).toBeHidden();
  await expect(editor.locator(".error-strip")).toHaveCount(0);
});

test("a delayed viewer cannot send through a model change", async ({ workspace, page }) => {
  let paused = false;
  const held: (() => void)[] = [];
  const submitted: string[] = [];
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const action = JSON.parse(String(frame)).command?.action;
      if (action?.type === "submit") submitted.push(action.expectedModel);
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (paused && !JSON.parse(String(frame)).error) held.push(() => socket.send(frame));
      else socket.send(frame);
    });
  });
  const desktop = await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: "v1-catalog" });
  const message = (p: Page) => p.getByRole("textbox", { name: "Message", exact: true });
  const picker = (p: Page) => p.getByRole("button", { name: /^Select model,/ });
  const draft = "Verify task model";
  await message(desktop).fill(draft);
  await expect(message(page)).toHaveValue(draft);
  await expect(picker(page)).toHaveAccessibleName(/Basic Low/);
  await picker(page).click();
  const plus = page.getByRole("option", { name: /Plus.*Claude Code/ });
  await expect(plus).toBeEnabled();
  paused = true;
  await plus.click();
  await expect(page.getByRole("option", { name: /Retired.*Claude Code/ })).toBeDisabled();
  await page.getByRole("button", { name: "Done" }).click();
  await page.keyboard.press("Enter");
  await expect(message(page)).toBeFocused();
  await expect(picker(desktop)).toHaveAccessibleName(/Plus Low/);
  await expect(page.locator(".model-notice")).toContainText("Message not sent");
  expect(submitted).toEqual([]);
  paused = false;
  for (const deliver of held.splice(0)) deliver();
  await expect(picker(page)).toHaveAccessibleName(/Plus Low/);
  paused = true;
  await picker(desktop).click();
  const hold = join(workspace.dir, "hold");
  await writeFile(hold, "");
  try {
    await desktop.getByRole("option", { name: /Basic.*Claude Code/ }).click();
    await desktop.getByRole("button", { name: "Done" }).click();
    await expect(desktop.locator(".model-notice")).toHaveText("Applying Basic…");
    await message(page).press("Enter");
    await expect(page.locator(".model-notice")).toHaveText(
      "Message not sent. Check the model before sending.",
    );
  } finally {
    await unlink(hold);
  }
  await expect(picker(desktop)).toHaveAccessibleName(/Basic Low/);
  await message(page).press("Enter");
  await expect.poll(() => submitted).toEqual(["plus", "plus"]);
  paused = false;
  for (const deliver of held.splice(0)) deliver();
  await expect(page.locator(".model-notice")).toContainText("model changed");
  for (const viewer of [desktop, page]) await expect(message(viewer)).toHaveValue(draft);
  await message(page).press("Enter");
  await expect(desktop.getByText("Running basic")).toBeVisible();
  expect(submitted).toEqual(["plus", "plus", "basic"]);
  const log = await readFile(join(workspace.dir, "requests.jsonl"), "utf8");
  expect(
    log.split("\n").filter((line) => line && JSON.parse(line).method === "session/prompt"),
  ).toHaveLength(1);
});

test("a refused selection cannot fall back to the previous model", async ({ workspace, page }) => {
  let refuse = true;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const { id, command } = JSON.parse(String(frame));
      if (refuse && command?.action?.type === "selectModel") {
        refuse = false;
        socket.send(JSON.stringify({ id, error: "Choose an available model on an idle thread." }));
      } else server.send(frame);
    });
  });
  const desktop = await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: "v1-catalog" });
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Verify task model");
  const picker = page.getByRole("button", { name: /^Select model,/ });
  await expect(picker).toHaveAccessibleName(/Basic Low/);
  for (const attempt of [1, 2]) {
    await picker.click();
    await page.getByRole("option", { name: /Plus.*Claude Code/ }).click();
    await page.getByRole("button", { name: "Done" }).click();
    if (attempt === 1) {
      await input.press("Enter");
      await expect(page.locator(".model-error")).toContainText("Could not apply Plus");
      await expect(page.locator(".composer .send")).toBeDisabled();
      await expect(input).toHaveValue("Verify task model");
    }
  }
  await expect(picker).toHaveAccessibleName(/Plus Low/);
  await input.press("Enter");
  await expect(desktop.getByText("Running plus")).toBeVisible();
  await expect(desktop.getByText("Running basic")).toHaveCount(0);
});

async function setup(page: Page) {
  await page.getByRole("button", { name: "Thread menu" }).click();
  const item = page.getByRole("menuitem", { name: "Session setup", exact: true });
  await expect(item).toBeEnabled();
  await item.click();
  return page.getByRole("dialog", { name: "Session setup" });
}

test("invalid MCP entries stay in setup and unsupported transports can be repaired without sending", async ({
  workspace,
}) => {
  const desktop = await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: "v1-queued" });
  const form = await setup(desktop);
  await form.getByText("External tools and initial settings").click();
  const servers = form.getByLabel("MCP servers");
  const save = form.getByRole("button", { name: "Save session setup" });
  const placeholder = await servers.getAttribute("placeholder");
  expect(placeholder).toBeTruthy();
  await servers.fill('[{"name":"docs","type":"http","url":"private-fixture"}]');
  await save.click();
  const alert = form.getByRole("alert");
  await expect(alert).toContainText(/MCP server 1.*URL/);
  await expect(alert).not.toContainText("private-fixture");
  await servers.fill(placeholder!);
  await save.click();
  await expect(form).toHaveCount(0);
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Review the trail");
  await message.press("Enter");
  const failure = desktop.getByRole("alert").filter({ hasText: "MCP server 1" });
  await expect(failure).toContainText("does not support MCP HTTP");
  await expect(failure.getByRole("button", { name: "Switch agent" })).toHaveCount(0);
  await failure.getByRole("button", { name: "Session setup" }).click();
  await expect(servers).toHaveValue(placeholder!);
  await servers.fill("");
  await save.click();
  await expect(form).toHaveCount(0);
  await expect(failure).toHaveCount(0);
  await expect(desktop.getByText("Review the trail", { exact: true })).toBeVisible();
  const resume = desktop.getByRole("button", { name: "Resume queue" });
  await expect(resume).toBeEnabled();
  const prompts = async () => {
    const log = await readFile(join(workspace.dir, "requests.jsonl"), "utf8").catch(() => "");
    return log
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((call) => call.method === "session/prompt")
      .map((call) => call.params.prompt[0].text);
  };
  expect(await prompts()).toEqual([]);
  await resume.click();
  await expect.poll(prompts).toEqual(["Review the trail"]);
});

test("a restored setup can release a closed folder after the agent is removed", async ({
  workspace,
  page: web,
}) => {
  const folder = join(workspace.dir, "closed");
  const proof = join(folder, "proof");
  await mkdir(folder);
  await writeFile(proof, "original");
  const action = {
    id: "clean",
    label: "Clean",
    hook: "cleanup",
    command: `node -e "require('node:fs').writeFileSync('closed/proof','cleaned')"`,
  };
  await writeFile(join(workspace.dir, "tuki.json"), JSON.stringify({ actions: [action] }));
  const open = () => workspace.open("session-options.ts");
  const form = await setup(await open());
  await form.getByLabel("Additional instructions").fill("Keep these instructions");
  await form.getByRole("button", { name: "Save session setup" }).click();
  await expect(form).toHaveCount(0);
  await workspace.close();
  // Restore a closed project reference whose original agent is no longer installed.
  {
    using db = new DatabaseSync(join(workspace.dir, "profile", "tuki.sqlite3"));
    const result = db
      .prepare(
        "UPDATE threads SET data=json_set(data,'$.provider','registry-retired','$.setup.directories',json_array(?)) WHERE json_extract(data,'$.setup.instructions')=?",
      )
      .run(folder, "Keep these instructions");
    expect(result.changes).toBe(1);
  }
  const desktop = await open();
  const button = (name: string) => desktop.getByRole("button", { name, exact: true });
  await button("Project actions").click();
  await button("Trust command").click();
  await expect(desktop.getByText(/Remove this folder from Session setup/)).toBeVisible();
  await expect(button("Run Clean")).toBeDisabled();
  expect(await readFile(proof, "utf8")).toBe("original");
  const restored = await setup(web);
  await expect(restored.getByRole("button", { name: "Preview agent settings" })).toHaveCount(0);
  await expect(restored.getByLabel("Additional instructions")).toHaveValue(
    "Keep these instructions",
  );
  await expect(restored.getByRole("checkbox", { name: /Give the agent access/ })).toHaveCount(0);
  await restored.getByRole("button", { name: "Save session setup" }).click();
  await expect(restored).toHaveCount(0);
  await button("Trust command").click();
  await button("Run Clean").click();
  await expect.poll(() => readFile(proof, "utf8")).toBe("cleaned");
  await expect((await setup(desktop)).getByLabel("Additional instructions")).toHaveValue(
    "Keep these instructions",
  );
});

const catalogUrl = "https://models.dev/models.json";
const basicSelected = ["Basic", "Plus", "Iris 5.6", "Meadow 7.2"];
const meadowSelected = ["Meadow 7.2", "Plus", "Iris 5.6", "Basic"];
const modelChoices = (page: Page) =>
  page
    .getByRole("listbox")
    .getByRole("option")
    .filter({ hasText: /Basic|Plus|Meadow|Iris/ });

async function holdCatalog(viewer: Page) {
  const release = Promise.withResolvers<void>();
  const requests: string[] = [];
  await viewer.route("https://models.dev/**", async (route) => {
    const request = route.request();
    requests.push(request.url());
    expect(request.method()).toBe("GET");
    expect(request.headers().referer).toBeUndefined();
    await release.promise;
    await route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: {
        "lab/snapshot-b": { id: "lab/snapshot-b", name: "Meadow", release_date: "2026-05" },
        "lab/iris": { id: "lab/iris", name: "Claude Iris 5.6", release_date: "2026-05-02" },
        "lab/plus": { id: "lab/plus", name: "Plus", release_date: "2026-06-01" },
      },
    });
  });
  return { viewer, release, requests };
}

for (const version of ["v1", "v2"]) {
  test(
    version + " sorts by coding score and sends with the exact model chosen",
    async ({ workspace, page: web }) => {
      const profile = join(workspace.dir, "profile");
      await mkdir(profile);
      const agent = (name: string) => ({
        name,
        version: "1.0.0",
        enabled: true,
        command: [
          process.execPath,
          join(peersDir, "session-options.ts"),
          version + "-picker",
          name,
        ],
      });
      await writeFile(
        join(profile, "agents.json"),
        JSON.stringify({ "registry-grove": agent("Grove"), "registry-orbit": agent("Orbit") }),
      );
      await web.setViewportSize({ width: 320, height: 780 });
      const desktop = await workspace.open("session-options.ts", {
        TUKI_TEST_PREVIEW: version + "-picker",
      });
      const [editor, observer] = version === "v1" ? [desktop, web] : [web, desktop];
      const picker = (page: Page) => page.getByRole("button", { name: /^Select model,/ });
      const rows = (page: Page) => page.getByRole("listbox").getByRole("option");
      const sort = (page: Page) => page.getByRole("button", { name: "Sort by coding score" });
      const release = Promise.withResolvers<void>();
      const requests: string[] = [];
      for (const viewer of [editor, observer])
        await viewer.route("https://livebench.ai/**", async (route) => {
          const request = route.request();
          requests.push(request.url());
          expect(request.method()).toBe("GET");
          expect(request.postData()).toBeNull();
          expect(request.headers().referer).toBeUndefined();
          await release.promise;
          await route.fulfill({
            headers: { "Access-Control-Allow-Origin": "*" },
            contentType: "text/csv",
            // Meadow has a matching label but the adapter's ID is an unrelated snapshot.
            body: "model,long_agentic,coding\nplus,1,90.5\nbasic,99,70\ngpt-7.2-meadow,1,99\n",
          });
        });
      await picker(editor).click();
      await expect(rows(editor)).toHaveCount(16);
      const original = await rows(editor).allTextContents();
      // Nothing is downloaded until someone asks for the scores.
      expect(requests).toEqual([]);
      await sort(editor).click();
      try {
        await expect.poll(() => requests).toHaveLength(1);
        await expect(rows(editor)).toHaveText(original.map((row) => row + "No score"));
      } finally {
        release.resolve();
      }
      const unscored = original.filter((row) => !/^(Plus|Basic)/.test(row));
      await expect(rows(editor)).toHaveText([
        ...Array<RegExp>(4).fill(/^Plus.*90\.5$/),
        ...Array<RegExp>(4).fill(/^Basic.*70$/),
        ...unscored.map((row) => row + "No score"),
      ]);
      await expect(editor.getByText(/LiveBench 2\.0 Coding/)).toBeVisible();
      await rows(editor)
        .filter({ hasText: /^Plus.*Orbit/ })
        .click();
      for (const viewer of [editor, observer])
        await expect(picker(viewer)).toHaveAccessibleName("Select model, Orbit, Plus Low");
      await editor.keyboard.press("Escape");
      const prompt = editor.getByRole("textbox", { name: "Message", exact: true });
      await prompt.fill("Verify task model");
      await prompt.press("Enter");
      for (const viewer of [editor, observer])
        await expect(viewer.getByText("Running plus", { exact: true })).toBeVisible();
      const prompts = (await readFile(join(workspace.dir, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((call) => call.method === "session/prompt");
      expect(prompts.map((call) => call.agent)).toEqual(["Orbit"]);

      // The order belongs to one viewer.
      await picker(observer).click();
      await expect(sort(observer)).toHaveAttribute("aria-pressed", "false");
      await expect(rows(observer).first()).toHaveText(/^Plus/);
      await expect(rows(observer).filter({ hasText: /90\.5|No score/ })).toHaveCount(0);
      expect(requests).toHaveLength(1);

      // After a restart offline, the saved scores keep the chosen order.
      await editor.clock.setFixedTime(Date.now() + 2 * 24 * 60 * 60 * 1000);
      await editor.unroute("https://livebench.ai/**");
      await editor.route("https://livebench.ai/**", (route) => route.abort());
      await editor.reload();
      await picker(editor).click();
      await expect(editor.getByText(/Couldn’t check for new scores/)).toBeVisible();
      await expect(sort(editor)).toHaveAttribute("aria-pressed", "true");
      await expect(rows(editor).first()).toHaveText(/^Plus.*90\.5$/);
      await sort(editor).click();
      await expect(rows(editor).filter({ hasText: /90\.5|No score/ })).toHaveCount(0);
    },
  );

  test(
    version + " selects the exact provider when models share names and IDs",
    async ({ workspace, page: web }) => {
      const profile = join(workspace.dir, "profile");
      await mkdir(profile);
      const agent = (name: string) => ({
        name,
        version: "1.0.0",
        enabled: true,
        command: [process.execPath, join(peersDir, "session-options.ts"), version + "-picker"],
      });
      await writeFile(
        join(profile, "agents.json"),
        JSON.stringify({ "registry-grove": agent("Grove"), "registry-orbit": agent("Orbit") }),
      );
      await web.setViewportSize({ width: 320, height: 780 });
      const desktop = await workspace.open("session-options.ts", {
        TUKI_TEST_PREVIEW: version + "-picker",
      });
      const [editor, observer] = version === "v1" ? [desktop, web] : [web, desktop];
      const picker = (page: Page) => page.getByRole("button", { name: /^Select model,/ });
      await editor.route(catalogUrl, (route) => route.fulfill({ json: {} }));
      await picker(editor).click();
      const menu = editor.getByRole("dialog", { name: "Select model" });
      const search = menu.getByRole("combobox");
      const rows = menu.getByRole("option");
      await expect(rows).toHaveCount(16);
      await search.fill("Plus");
      await expect(rows).toHaveCount(4);
      // Fuzzy matching across a model and its keywords used to put Basic from Grove first.
      await search.fill("Orbit");
      await expect(rows).toHaveCount(4);
      await expect(rows.filter({ hasText: "Orbit" })).toHaveCount(4);
      await search.fill(" oRBit ");
      await expect(rows).toHaveCount(4);
      await expect(rows.first()).toHaveAttribute("aria-selected", "true");
      await search.press("Enter");
      await expect(picker(observer)).toHaveAccessibleName("Select model, Orbit, Basic Low");
      await expect(menu).toBeHidden();
      await picker(editor).click();
      await expect(rows.first()).toHaveAttribute("aria-current", "true");
      await menu.getByRole("option", { name: /Basic.*Grove/ }).click();
      for (const viewer of [editor, observer]) {
        await expect(picker(viewer)).toHaveAccessibleName("Select model, Grove, Basic Low");
      }
    },
  );

  test(
    version + " recovers from an advertised model rejection in the same session",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open("session-options.ts", {
        TUKI_TEST_PREVIEW: version + "-catalog",
      });
      const [editor, observer] = version === "v1" ? [desktop, web] : [web, desktop];
      await web.setViewportSize({ width: 320, height: 780 });
      const picker = (page: Page) => page.getByRole("button", { name: /^Select model,/ });
      await picker(editor).click();
      const menu = editor.getByRole("dialog", { name: "Select model" });
      const retired = menu.getByRole("option", { name: /Retired.*Claude Code/ });
      await expect(retired).toBeVisible();
      const hold = join(workspace.dir, "hold-start");
      await writeFile(hold, "");
      try {
        await retired.click();
        await expect(retired).toHaveAttribute("aria-busy", "true");
        await expect(retired).toContainText("Applying");
        await expect(menu.getByRole("button", { name: "High" })).toBeDisabled();
        await expect(menu.getByRole("combobox", { name: "Access" })).toHaveCount(0);
        if (version === "v1") await menu.getByRole("button", { name: "Done" }).click();
        else await editor.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
        await expect(editor.locator(".model-notice[role=status]")).toHaveText("Applying Retired…");
      } finally {
        await unlink(hold);
      }
      await editor.getByRole("textbox", { name: "Message", exact: true }).fill("Keep this draft");
      for (const viewer of [editor, observer]) {
        await expect(viewer.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
          "Keep this draft",
        );
        const error = viewer.locator(".model-notice[role=alert]");
        await expect(error).toContainText("Choose another model");
        await expect(error).toBeVisible();
        await expect(viewer.locator(".composer .send")).toBeDisabled();
        await expect(viewer.getByText(/Choose another model/)).toHaveCount(1);
        expect(
          await error.evaluate(
            (e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth,
          ),
        ).toBe(true);
      }
      await picker(editor).click();
      await expect(menu.getByRole("alert")).toContainText("Choose another model");
      await expect(retired).toBeEnabled();
      await expect(picker(observer)).toHaveAccessibleName("Select model, Claude Code, Basic Low");
      await expect(editor.getByText(/Choose another model/)).toHaveCount(1);
      await menu.getByRole("option", { name: /Plus.*Claude Code/ }).click();
      await expect(menu.getByRole("button", { name: "High" })).toBeEnabled();
      for (const viewer of [editor, observer]) {
        await expect(picker(viewer)).toHaveAccessibleName("Select model, Claude Code, Plus Low");
        await expect(
          viewer.getByText(
            /The agent (?:ran into|could not)|Choose another model|private diagnostic/,
          ),
        ).toHaveCount(0);
      }
      const calls = (await readFile(join(workspace.dir, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(calls.filter((call) => call.method === "session/new")).toHaveLength(1);
      expect(
        calls
          .filter((call) => call.method === "session/set_config_option")
          .map(({ params }) => [params.sessionId, params.configId, params.value]),
      ).toEqual([
        ["fixture", "model", "retired"],
        ["fixture", "model", "plus"],
      ]);
    },
  );

  test(
    version + " keeps a draft switchable after startup notices",
    async ({ workspace, page: web }) => {
      const hold = join(workspace.dir, "hold");
      await writeFile(hold, "");
      const open = () =>
        workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: version + "-startup" });
      const desktop = await open();
      const [editor, observer] = version === "v1" ? [desktop, web] : [web, desktop];
      const picker = (page: Page) => page.getByRole("button", { name: /^Select model,/ });
      const draft = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
      await draft(editor).fill("Review the launch");
      await expect(picker(editor)).toHaveAccessibleName("Select model, Claude Code, Basic");
      await expect(draft(observer)).toHaveValue("Review the launch");
      await unlink(hold);
      for (const viewer of [editor, observer])
        await expect(
          viewer.getByText(/Could not start Remote Control.*Disabled by policy/),
        ).toBeVisible();
      await picker(editor).click();
      const search = editor.getByPlaceholder("Search models");
      await search.fill("Codex");
      await editor.getByRole("option", { name: "Codex", exact: true }).click();
      await expect(picker(editor)).toHaveAccessibleName("Select model, Codex, Basic");
      await expect(search).toHaveValue("");
      await editor.getByRole("option", { name: /Plus.*Claude Code/ }).click();
      await expect(picker(observer)).toHaveAccessibleName("Select model, Claude Code, Plus");
      await editor.reload();
      await expect(picker(editor)).toHaveAccessibleName("Select model, Claude Code, Plus");
      await picker(editor).click();
      const codex = editor.getByRole("option", { name: /Plus.*Codex/ });
      await expect(codex).toBeEnabled();
      await codex.click();
      for (const viewer of [editor, observer]) {
        await expect(picker(viewer)).toHaveAccessibleName("Select model, Codex, Plus");
        await expect(draft(viewer)).toHaveValue("Review the launch");
        await expect(viewer.locator(".notice")).toHaveCount(1);
      }
      await workspace.close();
      {
        using db = new DatabaseSync(join(workspace.dir, "profile", "tuki.sqlite3"), {
          readOnly: true,
        });
        const rows = db.prepare("SELECT data FROM entries").all();
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toMatch(/Remote Control connected|private-session/);
      }
      const reopened = await open();
      await expect(draft(reopened)).toHaveValue("Review the launch");
      await expect(picker(reopened)).toHaveAccessibleName("Select model, Codex");
      await expect(
        reopened.getByText(/Could not start Remote Control.*Disabled by policy/),
      ).toBeVisible();
    },
  );

  test(
    version + " offers remembered Codex models in another No Project draft",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open("session-options.ts", {
        TUKI_TEST_PREVIEW: version + "-startup",
      });
      const editor = version === "v1" ? desktop : web;
      const picker = editor.getByRole("button", { name: /^Select model,/ });
      await editor.getByRole("button", { name: "New thread in No Project", exact: true }).click();
      await expect(editor.locator(".center .crumb span")).toHaveText("No Project");
      await picker.click();
      await editor.getByRole("option", { name: "Codex", exact: true }).click();
      await expect(picker).toHaveAccessibleName("Select model, Codex, Basic");
      await editor.keyboard.press("Escape");
      await editor.keyboard.press("Control+n");
      await expect(picker).toHaveAccessibleName("Select model, Claude Code, Basic");
      await picker.click();
      const codex = editor.getByRole("option", { name: /Plus.*Codex/ });
      await expect(codex).toBeVisible();
      await codex.click();
      await expect(picker).toHaveAccessibleName("Select model, Codex, Plus");
      await expect(editor.locator(".message, .notice, .handoff")).toHaveCount(0);
    },
  );

  test(
    version + " confirms effort and approvals across both viewers",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open("session-options.ts", {
        TUKI_TEST_PREVIEW: version + "-picker",
      });
      await web.setViewportSize({ width: 320, height: 780 });
      const [editor, observer] = version === "v1" ? [desktop, web] : [web, desktop];
      const picker = (page: Page) => page.getByRole("button", { name: /^Select model,/ });
      const mode = (page: Page) => page.getByRole("combobox", { name: "Access", exact: true });
      const effort = (page: Page, name: string) =>
        page.getByRole("group", { name: "Effort" }).getByRole("button", { name, exact: true });
      const catalogs = await Promise.all([editor, observer].map(holdCatalog));
      // Both viewers share one discovery per provider before either opens the picker.
      const trace = async () =>
        (
          await readFile(join(workspace.dir, "requests.jsonl"), "utf8").catch((error) => {
            if (error.code === "ENOENT") return "";
            throw error;
          })
        )
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      await expect
        .poll(async () => (await trace()).map((row) => row.method))
        .toEqual(["session/options", "session/options"]);
      expect(catalogs.flatMap((c) => c.requests)).toEqual([]);
      await picker(editor).click();
      await expect(editor.getByRole("option", { name: /Basic.*Codex/ })).toBeVisible();
      await expect(editor.getByRole("option", { name: /Start session$/ })).toHaveCount(0);
      await expect(effort(editor, "High")).toBeDisabled();
      await expect(editor.getByRole("combobox", { name: "Access" })).toHaveCount(0);
      await expect(picker(observer)).toHaveAccessibleName("Select model, Claude Code");
      await editor.getByRole("option", { name: /Basic.*Claude Code/ }).click();
      await expect(effort(editor, "High")).toBeEnabled();
      await editor.keyboard.press("Escape");
      const filter = (page: Page) =>
        page
          .getByRole("group", { name: "Filter by provider" })
          .getByRole("button", { name: "Claude Code" })
          .click();
      for (const { viewer, release } of catalogs) {
        await expect(picker(viewer)).toHaveAccessibleName("Select model, Claude Code, Basic Low");
        await picker(viewer).evaluate((button) =>
          button.addEventListener("click", () => performance.mark("open-picker"), { once: true }),
        );
        await picker(viewer)
          .locator(viewer === desktop ? ".agent-icon" : ".model-effort")
          .click();
        const menu = viewer.getByRole("dialog", { name: "Select model" });
        const models = menu.getByRole("listbox");
        await expect(menu).toBeInViewport({ ratio: 1 });
        const elapsed = await menu.evaluate(
          () => performance.measure("shown", "open-picker").duration,
        );
        console.log(
          viewer === desktop ? "Desktop" : "Web",
          Math.round(elapsed),
          "ms to show picker",
        );
        const prompt = await viewer.locator(".composer").first().boundingBox();
        const panel = await menu.boundingBox();
        if (!prompt || !panel) throw new Error("Expected the message and model picker together");
        expect(panel.y + panel.height, "picker clears the draft").toBeLessThan(prompt.y);
        await expect(menu.locator("img, input[type=radio]")).toHaveCount(0);
        const choices = modelChoices(viewer);
        await filter(viewer);
        await expect(choices.locator(".agent-icon")).toHaveCount(4);
        await expect(picker(viewer).locator(".agent-icon")).toBeVisible();
        await expect(picker(viewer)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        try {
          await expect(choices).toHaveText(["Basic", "Plus", "Meadow 7.2", "Iris 5.6"]);
        } finally {
          release.resolve();
        }
        await expect(choices).toHaveText(basicSelected);
        await expect(choices.first()).toHaveAttribute("aria-current", "true");
        await viewer.keyboard.press("Escape");
        await picker(viewer).click();
        await filter(viewer);
        await expect(choices).toHaveText(basicSelected);
        await expect(effort(viewer, "Low")).toHaveAttribute("aria-pressed", "true");
        await expect(effort(viewer, "High")).toHaveAttribute("aria-pressed", "false");
        const footer = menu.locator(".model-footer");
        for (const label of ["Access", "Speed"]) {
          const lines = await footer.getByText(label, { exact: true }).evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getClientRects().length;
          });
          expect(lines, label + " fits on one line").toBe(1);
        }
        await expect(footer.getByRole("button", { name: "Standard" })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await expect(mode(viewer).locator("option:checked")).toHaveText("Plan");
        await expect(
          mode(viewer).getByRole("option", { name: "Full access", selected: false }),
        ).toHaveCount(1);
        await expect(footer.locator("select")).toHaveCount(1);
        expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        const list = await models.boundingBox();
        const high = await effort(viewer, "High").boundingBox();
        const bottom = await footer.boundingBox();
        if (!list || !high || !bottom)
          throw new Error("Expected all three picker regions to be visible");
        expect(high.x).toBeGreaterThanOrEqual(list.x + list.width);
        expect(bottom.y).toBeGreaterThanOrEqual(high.y + high.height);
      }
      // Pointer selection keeps effort controls open. Enter returns to typing.
      await editor.getByPlaceholder("Search models").fill("GPT-7.2 Meadow");
      if (editor === web) {
        await editor.getByPlaceholder("Search models").press("Enter");
        await expect(editor.getByPlaceholder("Search models")).toHaveCount(0);
        await picker(editor).click();
        await filter(editor);
      } else await editor.getByRole("option", { name: "Meadow 7.2", exact: true }).click();
      for (const viewer of [editor, observer]) {
        await expect(picker(viewer)).toHaveText("Meadow 7.2 Low");
        await expect(modelChoices(viewer)).toHaveText(meadowSelected);
        await expect(modelChoices(viewer).first()).toHaveAttribute("aria-current", "true");
        await expect(modelChoices(viewer).first().locator(".model-check")).toBeVisible();
      }
      if (editor === web) await effort(editor, "High").press("Enter");
      else await effort(editor, "High").click();
      await expect(mode(observer).locator("option:checked")).toHaveText("Plan");
      await mode(editor).selectOption({ label: "Project review" });
      await editor.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(mode(editor).locator("option:checked")).toHaveText("Plan");
      await mode(editor).selectOption({ label: "Project review" });
      await editor.getByRole("button", { name: "Change approvals", exact: true }).click();
      for (const viewer of [editor, observer]) {
        await expect(mode(viewer).locator("option:checked")).toHaveText("Project review");
        // The confirmed mode follows the effort write on the same adapter.
        expect(await effort(viewer, "High").getAttribute("aria-pressed")).toBe("true");
        await expect(effort(viewer, "Low")).toHaveAttribute("aria-pressed", "false");
        await expect(picker(viewer)).toHaveAccessibleName(
          "Select model, Claude Code, Meadow 7.2 High",
        );
        await expect(picker(viewer)).toHaveText("Meadow 7.2 High");
        const level = picker(viewer).locator(".model-effort");
        await expect(level).toBeVisible();
        expect(
          await level.evaluate((el) => {
            const button = el.closest("button")!.getBoundingClientRect();
            const label = el.getBoundingClientRect();
            return (
              el.scrollWidth <= el.clientWidth &&
              label.left >= button.left &&
              label.right <= button.right
            );
          }),
        ).toBe(true);
      }
      await editor.getByRole("button", { name: "Done", exact: true }).click();
      await expect(editor.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();
      await observer.keyboard.press("Escape");
      await expect(observer.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();
      for (const { requests } of catalogs) expect(requests).toEqual([catalogUrl]);

      // A failed refresh after a restart must leave the last working order intact.
      await editor.evaluate(() => {
        const key = "tuki:model-releases:v1";
        const cache = JSON.parse(localStorage.getItem(key)!);
        cache.updatedAt -= 2 * 24 * 60 * 60 * 1000;
        localStorage.setItem(key, JSON.stringify(cache));
      });
      await editor.route(catalogUrl, (route) => route.abort());
      await editor.reload();
      await expect(picker(editor)).toHaveText("Meadow 7.2 High");
      const failed = editor.waitForEvent("requestfailed", (req) => req.url() === catalogUrl);
      await picker(editor).click();
      await failed;
      await filter(editor);
      await expect(modelChoices(editor)).toHaveText(meadowSelected);
      await expect(modelChoices(editor).first()).toHaveAttribute("aria-current", "true");

      const calls = (await readFile(join(workspace.dir, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(calls.map((call) => call.method)).toEqual([
        "session/options",
        "session/options",
        "session/new",
        "session/set_config_option",
        "session/set_config_option",
        "session/set_config_option",
      ]);
      const select = version === "v2" ? { type: "id" } : {};
      expect(calls.slice(3).map(({ params }) => params)).toEqual([
        { sessionId: "fixture", configId: "model", value: "snapshot-b", ...select },
        { sessionId: "fixture", configId: "reasoning_effort", value: "high", ...select },
        { sessionId: "fixture", configId: "mode", value: "project-review", ...select },
      ]);
    },
  );

  test(
    version + " publishes a blank chat only when the user saves setup",
    async ({ workspace, page: web }) => {
      const open = () => workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: version });
      const desktop = await open();
      const [editor, observer] = version === "v1" ? [desktop, web] : [web, desktop];
      const rows = observer.locator(".thread-name");
      await expect(rows).toHaveCount(1);
      await editor.getByRole("button", { name: "New thread in No Project", exact: true }).click();
      await expect(editor.locator(".center .crumb span")).toHaveText("No Project");
      const folder = await editor.locator(".center .crumb span").getAttribute("title");
      if (!folder) throw new Error("Missing folder for the new chat");
      const picker = editor.getByRole("button", { name: /^Select model,/ });
      await picker.click();
      await editor.getByRole("option", { name: /Basic.*Codex/ }).click();
      await editor.keyboard.press("Escape");
      await expect(picker).toHaveAccessibleName("Select model, Codex, Basic");
      await observer.reload();
      await expect(rows).toHaveCount(1);
      const form = await setup(editor);
      await form.getByLabel("Additional instructions").fill("Check the examples");
      await form.getByRole("button", { name: "Save session setup" }).click();
      await expect(form).toHaveCount(0);
      await expect(rows).toHaveCount(2);
      await workspace.close();
      const reopened = await open();
      const reader = version === "v1" ? web : reopened;
      await reader.locator('.thread-name[title^="Codex"]').click();
      await expect(reader.locator(".center .crumb span")).toHaveAttribute("title", folder);
      await expect(reader.getByRole("button", { name: /^Select model,/ })).toHaveAccessibleName(
        "Select model, Codex",
      );
      await expect((await setup(reader)).getByLabel("Additional instructions")).toHaveValue(
        "Check the examples",
      );
    },
  );

  for (const type of ["fork", "forkAt", "import"]) {
    test(`${version} repairs a closed folder without losing a pending ${type}`, async ({
      workspace,
      page: web,
    }) => {
      const open = () =>
        workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: version + "-pending" });
      await open();
      await workspace.close();
      const pending = {
        type,
        sessionId: "source",
        ...(type === "forkAt" ? { cursorId: "saved-point" } : {}),
      };
      const closed = join(workspace.dir, "old-project");
      await mkdir(closed);
      const path = join(workspace.dir, "profile", "tuki.sqlite3");
      {
        using db = new DatabaseSync(path);
        const result = db
          .prepare(
            "UPDATE threads SET data=json_set(data,'$.setup',json(?),'$.pendingSession',json(?))",
          )
          .run(
            JSON.stringify({ instructions: "", replace: false, directories: [closed] }),
            JSON.stringify(pending),
          );
        expect(result.changes).toBe(1);
      }
      const desktop = await open();
      const [editor, other] = version === "v1" ? [desktop, web] : [web, desktop];
      await startAgent(other);
      await expect(editor.getByText(/Reopen the folders in Session setup/)).toBeVisible();
      const dialog = await setup(editor);
      await expect(dialog.getByRole("button", { name: "Preview agent settings" })).toHaveCount(0);
      await dialog.getByRole("button", { name: "Save session setup" }).click();
      await expect(dialog).toHaveCount(0);
      await workspace.close();
      {
        using db = new DatabaseSync(path, { readOnly: true });
        const data = db.prepare("SELECT data FROM threads").get()?.data;
        if (typeof data !== "string") throw new Error("Missing stored thread");
        const saved = JSON.parse(data);
        expect(saved.pendingSession).toEqual(pending);
        expect(saved.setup ?? null).toBeNull();
      }
      if (type === "forkAt") {
        using db = new DatabaseSync(path);
        db.prepare(
          "INSERT OR REPLACE INTO outbox SELECT id,json_object('id',id,'queue',json(?)) FROM threads",
        ).run(JSON.stringify([{ id: "queued-message", text: "Review this later" }]));
      }
      const reopened = await open();
      const starter = version === "v1" ? web : reopened;
      await starter.getByRole("button", { name: /^Select model,/ }).click();
      const basic = starter.getByRole("option", { name: /Basic.*Claude Code/ });
      await expect(basic).toBeVisible();
      // A waiting message must not block a model choice or lose the pending fork.
      if (type === "forkAt") await basic.click();
      else await starter.getByRole("option", { name: /Start session$/ }).click();
      await expect(starter.getByRole("combobox", { name: "Access" })).toHaveValue("plan");
      await starter.keyboard.press("Escape");
      if (type === "forkAt") {
        await expect(starter.getByRole("button", { name: "Resume queue" })).toBeEnabled();
        await expect(starter.getByText("Review this later")).toBeVisible();
      }
      await expect(reopened.getByRole("button", { name: /^Select model,/ })).toHaveAccessibleName(
        "Select model, Claude Code, Basic",
      );
      const trace = await readFile(join(workspace.dir, "requests.jsonl"), "utf8");
      const all = trace
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(all.some((call) => call.method === "session/options")).toBe(true);
      const calls = all.filter((call) => call.method !== "session/options");
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe(
        type !== "import" ? "session/fork" : version === "v1" ? "session/load" : "session/resume",
      );
      expect(calls[0].sessionId).toBe(pending.sessionId);
      expect(calls[0].cursorId).toBe(pending.cursorId);
      expect(calls[0].replayFrom).toEqual(
        type === "import" && version === "v2" ? { type: "start" } : undefined,
      );
      expect(calls[0].additionalDirectories ?? []).toEqual([]);
      if (type === "forkAt") {
        await starter.getByRole("button", { name: "Resume queue" }).click();
        await expect
          .poll(async () => {
            const resumed = await readFile(join(workspace.dir, "requests.jsonl"), "utf8");
            return resumed
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line))
              .filter((call) => call.method === "session/prompt");
          })
          .toEqual([
            expect.objectContaining({
              params: expect.objectContaining({
                sessionId: "forked",
                prompt: expect.arrayContaining([
                  expect.objectContaining({ type: "text", text: "Review this later" }),
                ]),
              }),
            }),
          ]);
      }
    });
  }

  test(
    version + " preview and persist starting options across desktop and web",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: version });
      const [editor, observer] = version === "v1" ? [desktop, web] : [web, desktop];
      async function trace() {
        const lines = await readFile(join(workspace.dir, "requests.jsonl"), "utf8");
        return lines
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      }
      const stale = await setup(observer);
      await stale.getByLabel("Additional instructions").fill("Older draft");
      const form = await setup(editor);
      await form.getByRole("button", { name: "Preview agent settings" }).click();
      await expect(
        form.getByText(version === "v2" ? /tidy, \/outline/ : /Reported mode: plan/),
      ).toBeVisible();
      await expect(form.getByText("Bypass review")).toHaveCount(0);
      await form.getByRole("combobox", { name: "Model" }).selectOption("plus");
      await form
        .getByRole("group", { name: "Fast responses" })
        .getByRole("button", { name: "Fast", exact: true })
        .click();
      await editor.keyboard.press("Escape");
      await editor.getByRole("button", { name: "Keep editing" }).click();
      await expect(form.getByRole("combobox", { name: "Model" })).toHaveValue("plus");
      await form.getByRole("button", { name: "Save session setup" }).click();
      await expect(form).toHaveCount(0);
      expect((await trace()).map((r) => r.method)).toEqual([
        "session/options",
        "session/options",
        "session/options",
      ]);
      await stale.getByRole("button", { name: "Save session setup" }).click();
      await expect(stale.getByRole("alert")).toHaveText(/Session settings changed/);
      await expect(stale.getByLabel("Additional instructions")).toHaveValue("Older draft");
      await observer.reload();
      const other = await setup(observer);
      await expect(other.getByLabel("Additional instructions")).toHaveValue("");
      const expected = [
        { configId: "model", value: "plus" },
        { configId: "fast", type: "boolean", value: true },
      ];
      await expect(other.getByLabel("Initial session options")).toHaveValue(
        JSON.stringify(expected),
      );
      await other.getByRole("button", { name: "Preview agent settings" }).click();
      await expect(other.getByRole("combobox", { name: "Model" })).toHaveValue("plus");
      await other.press("Escape");
      await observer.getByRole("button", { name: /^Select model,/ }).click();
      await observer.getByRole("option", { name: /Plus.*Claude Code/ }).click();
      await observer.keyboard.press("Escape");
      for (const viewer of [editor, observer]) {
        await expect(viewer.getByRole("button", { name: /^Select model,/ })).toHaveAccessibleName(
          "Select model, Claude Code, Plus",
        );
        await viewer.getByRole("button", { name: /^Select model,/ }).click();
        await expect(viewer.getByRole("combobox", { name: "Access" })).toHaveValue("plan");
        await expect(
          viewer.getByRole("group", { name: "Speed" }).getByRole("button", { name: "Fast" }),
        ).toHaveAttribute("aria-pressed", "true");
        await viewer.keyboard.press("Escape");
      }
      const calls = await trace();
      expect(calls.map((r) => r.method)).toEqual([
        "session/options",
        "session/options",
        "session/options",
        "session/options",
        "session/new",
      ]);
      // v1 uses the implicit select discriminator on the wire.
      expect(calls[4].initial).toEqual(
        version === "v1"
          ? expected
          : [{ configId: "model", type: "id", value: "plus" }, expected[1]],
      );
      const composer = observer.getByRole("textbox", { name: "Message", exact: true });
      await composer.fill("/");
      await expect(observer.getByText("Tidy code")).toHaveCount(0);
      await expect(observer.getByText("Outline files")).toHaveCount(0);
    },
  );
}
