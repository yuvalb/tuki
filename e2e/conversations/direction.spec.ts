import { expect, type Page } from "@playwright/test";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true });

const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

test("mixed directions survive editing, delivery, search and reload", async ({
  context,
  page: web,
  pairPhone,
}) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 320, height: 720 });
  const { desktop } = await pairPhone(phone);

  const draft = "שלום Tuki 42!\nCheck /review now";
  await composer(phone).fill(draft);
  for (const viewer of [desktop, web, phone]) {
    await expect(composer(viewer)).toHaveValue(draft);
    await expect(composer(viewer)).toHaveCSS("direction", "rtl");
    const mirror = viewer.locator(".prompt-decoration");
    await expect(mirror).toHaveCSS("unicode-bidi", "plaintext");
    await expect(mirror).toHaveCSS("direction", "rtl");
    await expect(mirror.locator("mark")).toHaveText("/review");
  }
  const message = [
    "שלום Tuki 42! נסו /review שוב",
    "مرحبا 123!",
    "English next.",
    "- קראו `src/app.ts` עכשיו",
    "> وضعیت پروژه",
    "| שם | Status |\n| --- | --- |\n| מסלול | Ready |",
    "הערה[^1]",
    "[^1]: פרטים נוספים",
  ].join("\n\n");
  await composer(desktop).fill(message);
  await expect(composer(phone)).toHaveValue(message);
  await button(phone, "Send message").tap();
  for (const viewer of [desktop, web, phone]) {
    const bubble = viewer.locator(".bubble").last();
    await expect(bubble).toHaveJSProperty("textContent", message);
    await expect(bubble).toHaveCSS("direction", "rtl");
    await expect(bubble).toHaveCSS("unicode-bidi", "plaintext");
    await expect(bubble.getByText("/review", { exact: true })).toHaveCSS("direction", "ltr");
    const reply = viewer.locator(".prose").last();
    await expect(reply.getByText("مرحبا 123!")).toHaveCSS("direction", "rtl");
    await expect(reply.getByText("English next.")).toHaveCSS("direction", "ltr");
    await expect(reply.locator("ul li")).toHaveCSS("direction", "rtl");
    const label = reply.locator('[id$="footnote-label"]');
    await expect(label).toHaveText("Footnotes");
    await expect(reply.locator("sup a")).toHaveAttribute(
      "aria-describedby",
      (await label.getAttribute("id"))!,
    );
    await expect(reply.locator('li[id$="user-content-fn-1"]')).toHaveCSS("direction", "rtl");
    await expect(reply.locator("ul li code")).toHaveCSS("direction", "ltr");
    await expect(reply.locator("blockquote")).toHaveCSS("border-right-style", "solid");
    await expect(reply.getByRole("columnheader", { name: "שם" })).toHaveCSS("direction", "rtl");
    await expect(reply.getByRole("cell", { name: "מסלול" })).toHaveCSS("direction", "rtl");
    await expect(reply.getByRole("cell", { name: "Ready" })).toHaveCSS("direction", "ltr");
    await expect(composer(viewer)).toHaveValue("");
    await expect(composer(viewer)).toHaveCSS("direction", "ltr");
  }
  await web.reload();
  await expect(web.locator(".bubble").last()).toHaveJSProperty("textContent", message);
  await web.keyboard.press("Control+f");
  const find = web.getByRole("searchbox", { name: "Find in thread" });
  await find.fill("שלום");
  await expect(find).toHaveCSS("direction", "rtl");
  await expect(web.locator('[data-search-match="true"] .bubble')).toHaveText(message);
});
