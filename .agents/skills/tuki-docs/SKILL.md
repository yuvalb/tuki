---
name: tuki-docs
description: Write and review Tuki's user guides, screenshots and feature finder. Use for the documentation review on every Tuki PR.
---

# Tuki docs

Write for people using Tuki. Each page should stand on its own. Readers may land here from search without knowing the rest of the product.

## Review the change

- In your dedicated worktree, compare the full PR diff with `apps/docs`, `README.md` and `DEVELOPMENT.md`. Check the labels in `libs/client/src`, the behavior in `apps/server/src` and the [tests for that workflow](../../../e2e/README.md).
- Follow the [privacy review](../../../AGENTS.md#privacy-review). Check examples, links, image contents and metadata for personal data and private context. Record what you inspected in the PR and have an independent reviewer verify it.
- Try the task. What should the reader click? What happens next? What could go wrong? Check permissions, persistence and differences between desktop and web.
- Update affected pages in the same PR for new features and changes to user-visible behavior. Follow the steps against the final revision, including after integration. Name each changed task, its guide and the visual you checked. Only use the no-update option for changes with no effect on users.

## Keep it short

Aim for under 500 words. The repository test fails a guide over 600, except the pages under **Look it up**. When a guide grows past the limit, cut it or give one task its own page. Never raise the limit or add an exception.

Keep a rare case only when missing it could cost someone work, money or privacy. Put other failures in `troubleshooting.mdx` and limits, fields and response codes in `reference/configuration.mdx`.

Start with the action. Use **bold** for labels people see. Give a short example only when it makes the next step clearer. Use the reader's project. Skip fictional stories, marketing, repeated introductions and implementation details.

Keep safety warnings beside the action. Tuck uncommon options and technical lookups inside a closed `<details>` block with a `<summary>`. Put contributor instructions in `DEVELOPMENT.md` or the package README and testing evidence in the PR. For agent tools, describe access in plain language and keep exact names in the lookup on `agents/tools.mdx`.

Prefer a section on an existing page. Pages live in `apps/docs/src/content/docs`. Add new pages to `apps/docs/sidebar.ts` and link them in `reference/features.mdx`. Keep incoming links working. When a section moves or gets a new heading, add the old one to `apps/docs/moved.ts` so the page forwards readers who saved the link. When a whole page goes, add it to `apps/docs/public/_redirects` with the section that replaced it. The repository test checks both lists and the preview check follows them in a browser. Link all desktop platforms to the same install page. Windows-only setup links sent macOS and Linux readers to a separate contributor guide. Keep PowerShell and Unix shell instructions in separate tabs and check both install sequences in the preview. See the [reader brief](reader-brief.md) for more context.

## Illustrate the task

Give each UI guide a real screenshot beside the action it explains. In longer guides, show each major task separately. Show where to start and what success or a consequential choice looks like. Prefer a close-up to a whole window. Keep instructions usable without images. Use a short caption to point out the detail that matters.

Use `GuideShot` with the original PNG dimensions and descriptive alt text. It reserves space and links to the full capture. For a sequence across devices or stages, use `GuideFlow` with short labels and outcomes. It stacks on phones. See the [backup guide](../../../apps/docs/src/content/docs/guides/backups.mdx) for both.

Keep the first useful image visible. A screenshot inside a closed disclosure hid the permission switches until readers opened troubleshooting. Place it beside the permission step and keep only optional detail in the disclosure.

The [preview check](../../../apps/docs/tests/visuals.ts) requires a visible example on new pages. Add key section IDs to the page’s existing list in `illustratedSections` when present. A duplicate Queue key once replaced the check for the running command screenshot. Run `moon run root:lint` to catch duplicate keys. The check assigns each image to the `##` heading above it, so a listed section needs its own `##`. `docs:validate` does not run this check. Keep downloads, troubleshooting and lookup pages in `textPages` only when text is clearer. Test by removing a required example in a disposable build and checking that the failure names the page and section.

A story can finish after signing out or revoking a device. Select a story that leaves the intended state visible, check the final controls after its play function and compare the new image with the guide. Never capture a pairing invitation or a login in progress.

## Show a control when words aren't enough

Show Tuki in use on the opening page. Keep the workspace visible without scrolling or opening a disclosure. Give small screens a legible close-up. Link each supporting screenshot to its guide and keep setup steps on the install page.

The workspace capture reads the Inter font installed with the docs. Use the full workspace install and a graphical session with Chromium and OpenSSL (from Git for Windows or on the Unix path). Run these commands from the worktree root. The [capture](scripts/capture-workspace.ts) pairs a touch browser with a temporary Electron project and a scripted agent. A narrow desktop window misses phone controls and permissions.

```sh
moon run root:capture-workspace
```

Inspect the desktop diff, the same follow-up on the phone, the full approval and the fictional model and effort. Match **Deny** by its exact name in the capture check. A partial match also found **Deny with a note** and stopped the capture. The [composition](scripts/compose-workspace.ts) illustrates **Reply** on a separate finished thread, because the thread on the phone is waiting for approval. Match the buttons to the current watch app. Check that the microphone, **Reply** and **In development** are legible at 320 pixels and on both sides of the 640-pixel breakpoint. Copy only `workspace-review.png` and `workspace-chat.png` from the printed directory to `apps/docs/public/images`.

Use fictional data, English text and a disposable profile. A settings capture once showed Hebrew selected and a chat capture mixed two languages, although the guides are in English. Check the selected values as well as the labels. Never capture personal projects, credentials, private links or accounts. From the worktree root, run

```sh
moon run root:capture-docs -- queue schedule
```

After editing a capture script, run `moon run root:format --force`. The edit dialog fixture produced the expected image but failed the root formatting check. The client formatter does not cover these scripts.

A story can report success after an interaction throws. In the review discussion, two Reply buttons matched and the screenshot showed no draft. Scope the action to the expanded discussion. Keep the capture check for `playFunctionThrewException` and verify that `moon run root:capture-docs -- review-thread` shows the draft and **Review reply**.

A shared control appears in more guides than the one you edit. A button added to the model picker left the handoff guide and the docs home page with an old screenshot. When a story’s visual baseline changes, search the capture script for its story ID and recapture every fixture that uses it. Compare each new PNG with the published one.

Some guides use a full story image under another name. The Threads guide missed new snooze choices because the capture script only used the thread menu to reach Settle. When updating the menu, compare [the menu reference](../../../apps/desktop/tests/visuals/workspace-client--thread-menu.png) with [the guide image](../../../apps/docs/public/images/thread-actions.png) and check that the same choices appear in both.

The [capture script](scripts/capture.ts) writes to a new folder in [the worktree’s temporary folder](../../../DEVELOPMENT.md#clean-up-a-worktree) and prints its path. Omit the names for all screenshots. Inspect each crop before copying it to `apps/docs/public/images`. Explain the important action in text and give each image useful alt text. Update each guide’s width and height from the new PNG. For responsive thumbnails compare the decoded file at `currentSrc` with the reserved aspect ratio. Density correction can round a displayed thumbnail by a pixel and falsely report a mismatch. Verify both preview widths.

For the phone guide, run `moon run root:capture-docs -- phone-pairing phone-chat phone-watch-access phone-access`. The phone captures use touch controls. Check that the pairing link is masked, the example device names match and the desktop capture shows the refreshed device list without a QR code. A full desktop panel can shrink to unreadable text on a phone. Capture it at a narrow width and check that you can read the device name and **Revoke** at 320 pixels.

Take `phone-watch.png` from the real watch app with fictional projects. The watch app blocks screenshots, so remove `FLAG_SECURE` in a disposable build. Show a conversation that needs you, the whole command above **Allow once** and the answer above **Reply**.

## Refresh the website images

Follow the [Apex Lab refresh instructions](../../../apps/website/README.md#refresh-the-workspace). Run `moon run root:capture-apex --force` to preview the client with fictional data. Check the nested threads, icons and interactive lap chart before replacing the shared workspace image. Then run `moon run root:capture-website --force` for the social card. Review both images for private information.

## Check the result

For branding changes, distinguish the local build from the installed app and published sites. A local preview once showed the new mark while both sites still served the old favicon. Check the icon linked by each deployed page after publication. The [docs preview](../../../apps/docs/tests/preview.ts) checks the served SVG and its content version so a changed icon gets a fresh URL.

1. Run `moon run docs:validate` and `moon run root:test-repository`. The phone and workflow guides once passed validation and both preview widths while exceeding 600 words. The repository test checks that limit and stops at the first long guide. Rerun it after shortening the page. Check any changed external links.
2. Start `moon run docs:dev`. Follow the updated steps from the sidebar and feature finder. Restart the preview if a changed component looks stale.
3. Run `node apps/docs/tests/preview.ts` in another terminal. Append the local port if it differs from 4322. Then run `moon run docs:preview-check`. It serves the build with the headers Cloudflare sends and fails on blocked scripts, broken search or `.html` links. Inspect desktop and phone views, including hidden images and keyboard navigation. Publish only on request.
4. Quality measures each affected site on the PR. To tune a page or reproduce a failure, run `moon run docs:performance --force` or `moon run website:performance --force` separately from other builds. Check the [mobile and desktop budgets](../../../DEVELOPMENT.md#site-performance), viewer fit after rotation, keyboard focus and reduced motion. Record the three-run Lighthouse CI medians in the PR.
5. After fixes or integration, compare the final behavior with the guide again. Follow the recovery steps for errors and stale state. Correct gaps and repeat the affected checks before reporting completion.
6. Complete the [project context review](../../../AGENTS.md#project-context-review). When a preview exposes a repeatable authoring mistake, update the relevant instruction here and extend the preview check where possible. Keep contributor procedures out of user guides.
