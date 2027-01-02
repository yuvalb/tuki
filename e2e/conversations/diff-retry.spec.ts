import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { startAgent } from "../fixtures/scripted-workspace.ts";
import { button, test } from "../fixtures/phone-browser.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

for (const lost of ["reply", "request", "reply at the draft limit"]) {
  test(
    "retry diff comments after a lost " + lost,
    async ({ workspace, page: web, pairPhone, isolatedPhone: phone }) => {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: workspace.dir, windowsHide: true, encoding: "utf8" });
      const route = join(workspace.dir, "routes.txt");
      const neighbor = join(workspace.dir, "guide.txt");
      git("init", "-q");
      await writeFile(route, "Home\nLake\nTrail\n");
      await writeFile(neighbor, "Park\n");
      git("add", "routes.txt", "guide.txt");
      await writeFile(route, "Home\nGarden\nTrail\n");

      let attempts = 0;
      await web.routeWebSocket("**/*", (socket) => {
        const server = socket.connectToServer();
        let muted = false;
        socket.onMessage((frame) => {
          if (
            JSON.parse(String(frame)).command?.action?.type === "appendDiffComments" &&
            ++attempts === 1
          ) {
            muted = true;
            setTimeout(() => {
              void socket.close({ code: 4001 });
              void server.close({ code: 4001 });
            }, 600);
            if (lost === "request") return;
          }
          server.send(frame);
        });
        server.onMessage((frame) => {
          if (!muted) socket.send(frame);
        });
      });

      const { desktop } = await pairPhone(phone);

      const full = lost === "reply at the draft limit";
      if (full) await web.setViewportSize({ width: 960, height: 760 });
      await startAgent(web);
      await message(web).fill("Keep my note");
      await expect(message(phone)).toHaveValue("Keep my note");
      await web.locator('.composer input[type="file"]').setInputFiles({
        name: "outline.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Outline"),
      });
      await expect(button(desktop, "Remove attachment, outline.txt")).toBeVisible();
      await web.keyboard.press("Control+Shift+g");
      const panel = web.getByRole("region", { name: "Git changes" });
      await panel.getByRole("button", { name: /M routes.txt/ }).click();
      await button(web, "Comment on added line 2").click();
      await web.getByRole("dialog").getByLabel("Comment").fill("Check bridge");
      await button(web, "Add comment").click();
      await button(web, "Review comments (1)").click();
      const append = button(web, "Add to draft");
      await append.click();
      const block = "routes.txt:2 (working, added)\n> +Garden\nCheck bridge";
      const before = lost === "request" ? "Keep my note" : "Keep my note\n\n" + block;
      await expect(web.getByRole("dialog").getByRole("alert")).toContainText("Check your draft");
      for (const page of [desktop, phone]) await expect(message(page)).toHaveValue(before);
      const edited = (before + "\nUpdated from the phone").padEnd(full ? 32_000 : 0, ".");
      await message(phone).fill(edited);
      await expect(web.locator("#prompt")).toHaveValue(edited);
      expect(attempts).toBe(1);
      await button(web, "Back").click();
      await button(web, "Review comments (1)").click();
      await append.click();
      await expect(web.getByRole("dialog")).toHaveCount(0);
      expect(attempts).toBe(2);
      const expected = lost === "request" ? edited + "\n\n" + block : edited;
      for (const page of [web, desktop, phone]) {
        await expect(message(page)).toHaveValue(expected);
        await expect(button(page, "Remove attachment, outline.txt")).toBeVisible();
        await expect(page.locator(".message.user")).toHaveCount(0);
      }
      await web.reload();
      await expect(message(web)).toHaveValue(expected);
      if (full) return;
      await button(web, "Send message").click();
      await expect(desktop.locator(".message.agent")).toContainText("Check bridge");
      const reply = await desktop.locator(".message.agent").innerText();
      expect(reply.match(/Check bridge/g)).toHaveLength(1);
      expect(reply).toContain("Updated from the phone");
      expect(reply).toContain("+Garden");
      expect(await readFile(neighbor, "utf8")).toBe("Park\n");
      expect(git("show", ":routes.txt").trim()).toBe("Home\nLake\nTrail");
    },
  );
}
