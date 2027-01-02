import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { startAgent, type ScriptedWorkspace } from "../fixtures/scripted-workspace.ts";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true });
const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const panel = (page: Page) => page.getByRole("region", { name: "Stash" });
const add = (page: Page) => button(page, "Add to draft, prompt 1");
const limit = "Stash up to 32 KB of prompt text.";

async function openStash(page: Page) {
  await button(page, "Attach").click();
  await page.getByRole("menuitem", { name: /^Stash(, .*)?$/ }).click();
}

async function startSession(desktop: Page) {
  await startAgent(desktop);
  // Stash works before the adapter is ready to record a prompt.
  await expect(desktop.getByRole("button", { name: /^Select model, .*Basic/ })).toBeVisible();
}

async function noPrompts(workspace: ScriptedWorkspace) {
  const log = await readFile(join(workspace.dir, "requests.jsonl"), "utf8");
  expect(log).toContain("session/new");
  expect(log).not.toContain("session/prompt");
}

test("a corrected save clears the Stash rejection on each viewer", async ({
  workspace,
  page: web,
  context,
  pairPhone,
}) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  const { desktop } = await pairPhone(phone, {
    script: "session-options.ts",
    env: { TUKI_TEST_PREVIEW: "v1" + "-queued" },
  });

  await startSession(desktop);
  const viewers = [web, desktop, phone];
  for (const viewer of viewers) await openStash(viewer);
  for (const [i, viewer] of viewers.entries()) {
    const other = viewers[(i + 1) % viewers.length]!;
    const long = "é".repeat(16001);
    await message(viewer).fill(long);
    await expect(message(other)).toHaveValue(long);
    await button(viewer, "Stash text").click();
    const rejection = panel(viewer).getByRole("alert");
    await expect(rejection).toHaveText(limit);
    await expect(rejection).toBeInViewport({ ratio: 1 });
    await expect(other.getByText(limit)).toHaveCount(0);
    await expect(message(viewer)).toHaveValue(long);
    const valid = i ? "Review " + i : "Valid now";
    await message(viewer).fill(valid);
    await expect(message(other)).toHaveValue(valid);
    await button(viewer, "Stash text").click();
    for (const target of viewers) {
      await expect(panel(target).locator(".stash-title").first()).toHaveText(valid);
      await expect(message(target)).toHaveValue("");
      await expect(target.locator(".message")).toHaveCount(0);
    }
    await expect(viewer.getByText(limit)).toHaveCount(0);
  }
  await noPrompts(workspace);
});

test("a stale Add to draft can be retried with the other viewer's edit", async ({
  workspace,
  page: web,
  context,
  pairPhone,
}) => {
  const held = Promise.withResolvers<() => void>();
  let attempts = 0;
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (
        JSON.parse(String(frame)).command?.action?.type === "restoreStashedPrompt" &&
        ++attempts === 1
      )
        held.resolve(() => server.send(frame));
      else server.send(frame);
    });
  });
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  const { desktop } = await pairPhone(phone, {
    script: "session-options.ts",
    env: { TUKI_TEST_PREVIEW: "v2" + "-queued" },
  });

  await startSession(desktop);
  await openStash(web);
  await message(web).fill("Review the map");
  await button(web, "Stash text").click();
  await add(web).click();
  const release = await held.promise;
  await message(phone).fill("Check the trail");
  await expect(message(web)).toHaveValue("Check the trail");
  release();
  const rejection = panel(web).getByRole("alert");
  await expect(rejection).toHaveText("Your draft changed. Review it before restoring.");
  await expect(message(desktop)).toHaveValue("Check the trail");
  await add(web).click();
  for (const viewer of [desktop, phone, web]) {
    await expect(message(viewer)).toHaveValue("Check the trail\n\nReview the map");
    await expect(viewer.locator(".message")).toHaveCount(0);
  }
  expect(attempts).toBe(2);
  await noPrompts(workspace);
  await expect(rejection).toHaveCount(0);
});

test("a late rejection stays out of a new thread's Stash", async ({ workspace, page: web }) => {
  const held = Promise.withResolvers<() => void>();
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((frame) => {
      if (JSON.parse(String(frame)).error === limit) held.resolve(() => socket.send(frame));
      else socket.send(frame);
    });
  });
  const desktop = await workspace.open("agent.ts");
  await openStash(web);
  await message(web).fill("é".repeat(16001));
  await button(web, "Stash text").click();
  const release = await held.promise;
  await button(web, "Close prompt panel").click();
  await web
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await expect(message(web)).toHaveValue("");
  await openStash(web);
  release();
  await message(web).fill("New route");
  await button(web, "Stash text").click();
  await expect(panel(web).locator(".stash-title")).toHaveText(["New route"]);
  await expect(web.getByText(limit)).toHaveCount(0);
  await expect(message(desktop)).toHaveValue("é".repeat(16001));
});

for (const delivered of [false, true]) {
  test(
    "check the draft after losing the restore " + (delivered ? "reply" : "request"),
    async ({ workspace, page: web, context, pairPhone }) => {
      const intercepted = Promise.withResolvers<() => Promise<void>>();
      let attempts = 0;
      await web.routeWebSocket("**/*", (socket) => {
        const server = socket.connectToServer();
        let suppress = false;
        socket.onMessage((frame) => {
          if (
            JSON.parse(String(frame)).command?.action?.type === "restoreStashedPrompt" &&
            ++attempts === 1
          ) {
            suppress = true;
            if (delivered) server.send(frame);
            intercepted.resolve(async () => {
              await Promise.all([socket.close({ code: 4001 }), server.close({ code: 4001 })]);
            });
          } else server.send(frame);
        });
        server.onMessage((frame) => {
          if (!suppress) socket.send(frame);
        });
      });
      const phone = await context.newPage();
      await phone.setViewportSize({ width: 390, height: 844 });
      const { desktop } = await pairPhone(phone, {
        script: "session-options.ts",
        env: { TUKI_TEST_PREVIEW: (delivered ? "v2" : "v1") + "-queued" },
      });

      await startSession(desktop);
      if (delivered) await web.addStyleTag({ content: ".center .chat { width: 320px; }" });
      else await web.setViewportSize({ width: 320, height: 640 });
      await openStash(web);
      await message(web).fill("Read the map");
      await button(web, "Stash text").click();
      await add(web).click();
      const disconnect = await intercepted.promise;
      const restored = delivered ? "Read the map" : "";
      await expect(message(phone)).toHaveValue(restored);
      await disconnect();
      const edited = delivered ? restored + " Check the gate." : "Check the gate.";
      await message(phone).fill(edited);
      await expect(message(desktop)).toHaveValue(edited);
      await expect(message(web)).toHaveValue(edited);
      expect(attempts).toBe(1);
      const warning = panel(web).getByRole("alert");
      await expect(warning).toHaveText(
        "Connection interrupted. Check the draft before adding this prompt again.",
      );
      await expect(warning).toBeInViewport({ ratio: 1 });
      expect(await panel(web).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(panel(web).locator(".stash-title")).toHaveText(["Read the map"]);
      await add(web).click();
      for (const viewer of [web, desktop, phone]) {
        await expect(message(viewer)).toHaveValue(edited + "\n\nRead the map");
        await expect(viewer.locator(".message")).toHaveCount(0);
      }
      expect(attempts).toBe(2);
      await noPrompts(workspace);
      await expect(panel(web).getByRole("alert")).toHaveCount(0);
    },
  );
}
