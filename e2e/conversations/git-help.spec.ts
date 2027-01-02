import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { button, test as base } from "../fixtures/phone-browser.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

async function conflict(root: string, tree: string) {
  const git = (...args: string[]) => runGit(root, ...args);
  git("config", "user.name", "Example");
  git("config", "user.email", "example@example.org");
  git("config", "core.hooksPath", join(root, "disabled"));
  git("config", "commit.gpgSign", "false");
  const file = join(root, "garden.txt");
  async function commit(name: string) {
    await writeFile(file, name + "\n");
    git("add", "garden.txt");
    git("commit", "-qm", name);
  }
  await commit("Garden");
  git("switch", "-qc", "topic");
  await commit(tree);
  git("switch", "-q", "main");
  await commit("Park");
  expect(() => git("merge", "topic")).toThrow();
  expect(git("status", "--porcelain").trim()).toBe("UU garden.txt");
  return readFile(file, "utf8");
}

function runGit(root: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    stdio: "pipe",
  });
}

const test = base.extend<{
  tracked: {
    desktop: Page;
    phone: Page;
    east: string;
    west: string;
    prompts: () => Promise<unknown[]>;
  };
}>({
  tracked: async ({ workspace, page: web, pairPhone, isolatedPhone: phone }, use) => {
    const atlas = join(workspace.dir, "Atlas");
    const east = join(workspace.dir, "East", "Orchard");
    const west = join(workspace.dir, "West", "Orchard");
    const log = join(workspace.dir, "prompts");
    for (const folder of [atlas, east, west]) runGit(workspace.dir, "init", "-qb", "main", folder);
    await phone.setViewportSize({ width: 320, height: 640 });
    const { desktop } = await pairPhone(phone, {
      script: "suggestions.ts",
      env: { TUKI_TEST_SUGGESTIONS: log },
    });

    async function open(root: string) {
      await web.keyboard.press("Control+o");
      const path = web.getByLabel("Folder path");
      await path.fill(root);
      await path.press("Enter");
      await expect(path).toBeHidden();
      await expect(web.locator(".center .crumb span")).toHaveAttribute("title", root);
      await expect(web.locator(".center .crumb span")).toHaveText(
        root === atlas ? "Atlas" : "Orchard",
      );
    }
    await open(atlas);
    await message(web).fill("Check the garden");
    await message(web).press("Enter");
    await expect(message(web)).toHaveValue("");
    await desktop.locator(".thread-name").filter({ hasText: "Check the garden" }).click();
    await button(phone, "Threads").tap();
    await phone.locator(".phone-threads button").filter({ hasText: "Check the garden" }).tap();
    await open(east);
    await open(west);
    await web.locator(".thread-name").filter({ hasText: "Check the garden" }).click();
    await expect(web.locator(".center .crumb span")).toHaveAttribute("title", atlas);
    await button(web, "Project actions").click();
    for (const folder of [east, west]) {
      const choices = web.getByLabel("Repository to track");
      await choices.selectOption(folder);
      await expect(choices).toHaveValue(folder);
      await button(web, "Track").click();
      const row = web
        .getByRole("dialog")
        .getByRole("listitem")
        .filter({
          has: web.getByText(folder, { exact: true }),
        });
      await expect(row.getByRole("button", { name: "Untrack" })).toBeEnabled();
      await expect(choices.getByText(folder, { exact: true })).toHaveCount(0);
    }
    await button(web, "Close project actions").click();
    const prompts = async () =>
      (await readFile(log, "utf8"))
        .split("\n")
        .slice(0, -1)
        .map((line) => JSON.parse(line).prompt);
    await use({ desktop, phone, east, west, prompts });
  },
});

test("Git help identifies the tracked checkout in the prompt sent from a phone", async ({
  workspace,
  page: web,
  tracked: { desktop, phone, east, west, prompts },
}) => {
  test.slow();
  const birch = await conflict(east, "Birch");
  const oak = await conflict(west, "Oak");
  const drafts: string[] = [];
  for (const [viewer, root, tree] of [
    [desktop, east, "Birch"],
    [web, west, "Oak"],
  ] as const) {
    await message(viewer).fill("Keep my edits.");
    await expect(message(phone)).toHaveValue("Keep my edits.");
    await viewer.keyboard.press("Control+Shift+g");
    await viewer.getByLabel("Git repository folder").selectOption({ label: root });
    await button(viewer, "Repository").click();
    const dialog = viewer.getByRole("dialog", { name: "Git repository" });
    await dialog.getByRole("button", { name: /garden.txt/ }).click();
    await expect(dialog.locator(".ws-resolution")).toContainText(tree);
    await button(viewer, "Ask agent to resolve").click();
    await expect(dialog).toBeHidden();
    await expect(message(phone)).toHaveValue(/^Keep my edits\.\n\nReview the Git conflicts/);
    drafts.push(await message(phone).inputValue());
    await expect(message(viewer)).toHaveValue(drafts.at(-1)!);
    if (viewer === desktop) {
      await message(desktop).fill("");
      await expect(message(web)).toHaveValue("");
    }
  }
  expect(await prompts()).toHaveLength(1);
  await button(phone, "Send message").tap();
  await expect.poll(prompts).toHaveLength(2);
  expect((await prompts())[1]).toEqual([{ type: "text", text: drafts[1] }]);
  expect(drafts[0]).toContain('"../East/Orchard"');
  expect(drafts[0]).not.toContain("West");
  expect(drafts[1]).toContain('"../West/Orchard"');
  expect(drafts[1]).not.toContain("East");
  expect(drafts.join("")).not.toContain(basename(workspace.dir));
  expect(await readFile(join(east, "garden.txt"), "utf8")).toBe(birch);
  expect(await readFile(join(west, "garden.txt"), "utf8")).toBe(oak);
  // A failed commit uses the same checkout even after the merge ends.
  await expect(message(web)).toHaveValue("");
  execFileSync("git", ["-C", west, "merge", "--abort"], { windowsHide: true });
  await mkdir(join(west, "disabled"));
  await writeFile(
    join(west, "disabled", "pre-commit"),
    "#!/bin/sh\necho 'Check tree names'\nexit 1\n",
    { mode: 0o755 },
  );
  await writeFile(join(west, "garden.txt"), "Meadow\n");
  const changes = web.getByRole("region", { name: "Git changes" });
  await changes.getByRole("button", { name: "Refresh", exact: true }).click();
  await button(web, "Stage garden.txt").click();
  await web.getByLabel("Commit message").fill("Plant trees");
  await button(web, "Commit staged").click();
  await button(web, "Confirm commit").click();
  await button(web, "Ask agent to fix").click();
  await expect(message(phone)).toHaveValue(
    /^Investigate the failed commit in .*"\.\.\/West\/Orchard"[\s\S]*Check tree names/,
  );
  await expect(web.getByLabel("Commit message")).toHaveValue("Plant trees");
  expect(await readFile(join(east, "garden.txt"), "utf8")).toBe(birch);
  expect(await prompts()).toHaveLength(2);
});

async function changeRoute(root: string) {
  await writeFile(join(root, "routes.txt"), "Home\nLake\nTrail\n");
  runGit(root, "add", "routes.txt");
  await writeFile(join(root, "routes.txt"), "Home\nGarden\nTrail\n");
}

async function reviewRoute(viewer: Page, root: string) {
  await viewer.keyboard.press("Control+Shift+g");
  await viewer.getByLabel("Git repository folder").selectOption({ label: root });
  await viewer
    .getByRole("region", { name: "Git changes" })
    .getByRole("button", { name: /M routes.txt/ })
    .click();
  await button(viewer, "Comment on added line 2").click();
  await viewer.getByRole("dialog").getByLabel("Comment").fill("Use the trail marker.");
  await button(viewer, "Add comment").click();
  await button(viewer, "Review comments (1)").click();
}

test("Identical diff comments reach the agent with distinct tracked checkouts", async ({
  page: web,
  tracked: { desktop, phone, east, west, prompts },
}) => {
  test.slow();
  const expected = ["East", "West"].map(
    (side) =>
      `Repository: "../${side}/Orchard" relative to the session's starting folder. If you cannot access it, stop and ask me.` +
      "\n\nroutes.txt:2 (working, added)\n> +Garden\nUse the trail marker.",
  );
  for (const root of [east, west]) await changeRoute(root);
  const drafts: string[] = [];
  for (const [viewer, root] of [
    [desktop, east],
    [web, west],
  ] as const) {
    await reviewRoute(viewer, root);
    // Include the complete tracked checkout header in the live byte count.
    const other = viewer === web ? desktop : web;
    const exact = "x".repeat(32_000 - Buffer.byteLength(expected[drafts.length]!) - 2);
    await message(other).fill(exact + "!");
    await expect(viewer.getByRole("dialog").getByRole("alert")).toContainText("1 byte over");
    await expect(button(viewer, "Add to draft")).toBeDisabled();
    await message(other).fill(exact);
    await expect(button(viewer, "Add to draft")).toBeEnabled();
    await message(other).fill("");
    await expect(viewer.locator("#prompt")).toHaveValue("");
    await button(viewer, "Add to draft").click();
    await expect(message(viewer)).toHaveValue(/Use the trail marker\.$/);
    const draft = await message(viewer).inputValue();
    drafts.push(draft);
    for (const page of [phone, web, desktop]) await expect(message(page)).toHaveValue(draft);
    expect(await prompts()).toHaveLength(drafts.length);
    await button(phone, "Send message").tap();
    await expect.poll(prompts).toHaveLength(drafts.length + 1);
    for (const page of [phone, web, desktop]) await expect(message(page)).toHaveValue("");
  }
  expect((await prompts()).slice(1)).toEqual(drafts.map((text) => [{ type: "text", text }]));
  expect(drafts).toEqual(expected);
  for (const root of [east, west]) {
    expect(await readFile(join(root, "routes.txt"), "utf8")).toBe("Home\nGarden\nTrail\n");
    expect(runGit(root, "show", ":routes.txt")).toBe("Home\nLake\nTrail\n");
  }
});

test("Untracking a repository after the last line check blocks its diff draft", async ({
  page: web,
  tracked: { desktop, phone, west, prompts },
}) => {
  test.slow();
  const held = Promise.withResolvers<() => void>();
  const rejected = Promise.withResolvers<void>();
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (frame.includes("appendDiffComments")) held.resolve(() => server.send(frame));
      else server.send(frame);
    });
    server.onMessage((frame) => {
      socket.send(frame);
      if (frame.includes("Tracked repository changed")) rejected.resolve();
    });
  });
  await web.reload();
  await web.locator(".thread-name").filter({ hasText: "Check the garden" }).click();
  await message(web).fill("Keep my edits.");
  await expect(message(phone)).toHaveValue("Keep my edits.");
  await changeRoute(west);
  await reviewRoute(web, west);
  await button(web, "Add to draft").click();
  const release = await held.promise;
  await button(desktop, "Project actions").click();
  const row = desktop.getByRole("listitem").filter({ hasText: west });
  await row.getByRole("button", { name: "Untrack" }).click();
  await expect(row).toBeHidden();
  release();
  await rejected.promise;
  await expect(message(phone)).toHaveValue("Keep my edits.");
  await expect(message(web)).toHaveValue("Keep my edits.");
  expect(await prompts()).toHaveLength(1);
});
