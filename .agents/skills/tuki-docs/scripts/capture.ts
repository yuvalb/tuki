// Use root:capture-docs for stories and root:capture-website for the finished page.
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { chromium, type Page, type Route } from "@playwright/test";
import { taskTemp } from "../../../../.github/quality/clean.ts";

type Fixture = {
  // Omit to capture the built website.
  story?: string;
  crop: string;
  width?: number;
  height?: number;
  // Keep the top of a long panel, in CSS pixels.
  keep?: number;
  margin?: number;
  padding?: string;
  keepFocus?: boolean;
  hasTouch?: boolean;
  prepare?(page: Page): Promise<unknown>;
};

type StoryWindow = typeof window & {
  __STORYBOOK_PREVIEW__: {
    currentRender: {
      phase: string;
      channel: {
        last(event: "storyFinished"): [{ storyId: string; status: string }] | undefined;
        last(event: "playFunctionThrewException"): unknown[] | undefined;
      };
    };
  };
};

const root = resolve("libs/client/storybook-static");
const website = resolve("apps/website/dist");
const origin = "https://storybook.invalid";
const site = "https://tuki.invalid";
const composer = { padding: "21px 0 0", keepFocus: true };

// A picture of the parrot’s button does nothing.
const hideButtons = (page: Page) =>
  page.addStyleTag({ content: ".perch button { display: none !important }" });

async function refreshJobs(page: Page) {
  await page.getByRole("button", { name: "Refresh project actions" }).click();
  await page.getByText("Measure rendering").waitFor();
  await page.getByRole("button", { name: "Run Check" }).waitFor();
}

const fixtures: Record<string, Fixture> = {
  "background-work": {
    story: "workspace-client--background-after-idle",
    crop: ".background-work",
    width: 560,
    margin: 12,
  },
  "plan-steps": {
    story: "chat-message--plan",
    crop: ".plan",
    width: 580,
  },
  "plan-comments": {
    story: "chat-plan-review--review-comments",
    crop: ".plan-review",
    margin: 0,
  },
  "remove-plan-comment": {
    story: "chat-plan-review--remove-comment",
    crop: ".discard-changes",
    margin: 0,
  },
  "reply-suggestions": {
    story: "chat-reply-suggestions--review",
    prepare: async (page) => {
      await page.getByLabel(/Isolated checkout/).check();
      await page.getByLabel("Branch name").fill("bike-lanes");
      await page.getByLabel(/I reviewed the selected/).check();
    },
    crop: ".reply-review",
    margin: 0,
  },
  "agent-changes": {
    story: "workspace-navigation--agent-updates",
    prepare: async (page) => {
      await page.getByRole("button", { name: "Cancel" }).click();
    },
    crop: ".agent-changes",
    margin: 0,
    width: 740,
    height: 850,
  },
  "whiteboard-access": {
    story: "workspace-whiteboard--board-access",
    crop: ".board-sharing",
    margin: 0,
    width: 860,
    height: 620,
  },
  "whiteboard-conflict": {
    story: "workspace-whiteboard--save-conflict",
    crop: ".whiteboard > header, .whiteboard-notice",
    margin: 0,
    width: 860,
    height: 620,
  },
  whiteboard: {
    story: "workspace-whiteboard--saved-sketch",
    crop: ".dialog",
    margin: 0,
    width: 860,
    height: 620,
  },
  "streaming-mode": {
    story: "preferences-settings--device-defaults",
    crop: '[data-setting="streaming"]',
    width: 680,
    height: 650,
  },
  "settings-search": {
    story: "preferences-settings--search-settings",
    crop: ".settings-header, .settings-shell nav, .settings-detail",
    margin: 0,
    width: 960,
    height: 580,
    keepFocus: true,
  },
  "manual-task": {
    story: "workspace-client--manual-task",
    crop: ".pa-detail",
    width: 880,
    margin: 0,
  },
  "project-activity": {
    story: "workspace-client--project-activity-board",
    crop: ".project-activity",
    width: 880,
    margin: 0,
  },
  "website-board": {
    story: "workspace-client--project-activity-board",
    crop: ".project-activity",
    width: 880,
    margin: 0,
    keep: 560,
  },
  "website-board-phone": {
    story: "workspace-client--project-activity-board",
    crop: ".project-activity",
    width: 390,
    margin: 0,
    keep: 392,
    hasTouch: true,
  },
  // The page's own hero, for link previews and the repository README.
  "website-social": {
    crop: "body",
    width: 1200,
    height: 630,
    margin: 0,
    prepare: hideButtons,
  },
  "website-readme": {
    crop: ".stage, .stage .perch",
    width: 1000,
    height: 1300,
    margin: 32,
    keep: 688,
    prepare: hideButtons,
  },
  "website-jobs": {
    story: "workspace-project-actions--review",
    crop: ".dialog.project-actions",
    width: 600,
    margin: 0,
    keep: 270,
    prepare: refreshJobs,
  },
  "website-computers": {
    story: "workspace-navigation--linked-computers",
    crop: ".sidebar",
    width: 360,
    height: 700,
    margin: 0,
    keep: 505,
  },
  "project-timeline": {
    story: "workspace-client--project-activity-timeline",
    crop: ".project-activity",
    width: 880,
    height: 1300,
    margin: 0,
  },
  "task-graph": {
    story: "workspace-client--project-dependencies",
    crop: ".task-graph",
    width: 760,
    height: 850,
    margin: 0,
  },
  "delegated-tasks": {
    story: "workspace-client--delegated-tasks",
    crop: ".side-view",
    width: 400,
    height: 650,
    margin: 0,
  },
  "choose-agent": {
    story: "workspace-client--first-agent",
    crop: ".composer-area",
    width: 760,
  },
  "project-location": {
    story: "workspace-client--project-location",
    crop: ".dialog",
    width: 760,
    margin: 0,
  },
  "work-summary": {
    story: "workspace-client--edit-summary",
    crop: ".work-result",
    width: 980,
  },
  "open-project": {
    story: "workspace-navigation--open-project-retry",
    crop: ".dialog",
    margin: 0,
    width: 760,
    height: 640,
  },
  "project-resources": {
    story: "workspace-client--linked-resources",
    crop: ".dialog.resources",
    margin: 0,
    width: 760,
    height: 850,
  },
  "discard-file": {
    story: "workspace-files-and-changes--discard-review",
    crop: ".dialog",
    width: 540,
  },
  "new-file": { story: "workspace-files-and-changes--create-file", crop: ".dialog", width: 540 },
  "branch-history": {
    story: "workspace-repository--compare-branch",
    crop: ".ws-history",
    width: 500,
  },
  "merge-conflict": { story: "workspace-repository--conflict", crop: ".dialog", width: 540 },
  "pull-branch": { story: "workspace-repository--fast-forward", crop: ".dialog", width: 540 },
  changes: { story: "workspace-client--changes", crop: ".ws-panel", width: 440, height: 490 },
  "diff-comment": {
    story: "workspace-files-and-changes--marked-diff",
    crop: ".ws-panel",
    width: 430,
    height: 245,
  },
  "replace-file": {
    story: "workspace-client--replace-file",
    crop: ".approval",
    width: 620,
  },
  "review-progress": {
    story: "workspace-files-and-changes--review-progress",
    crop: ".ws-panel",
    width: 430,
    height: 230,
    async prepare(page) {
      await page.getByRole("button", { name: "Go back" }).click();
      await page.getByText("1/3 reviewed").waitFor();
      await page.getByRole("button", { name: /M routes.txt Viewed/ }).click();
      await page.getByRole("checkbox", { checked: true }).waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  },
  "thread-commands": {
    story: "workspace-client--thread-menu",
    prepare: async (page) => {
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+k");
      await page.locator(".palette input").fill("Snooze for 1 hour");
      await page.getByRole("option", { name: "Snooze for 1 hour" }).waitFor();
    },
    crop: ".palette",
    margin: 6,
    width: 1080,
  },
  "thread-attention": {
    story: "workspace-navigation--thread-attention",
    crop: ".sidebar",
    width: 320,
    height: 520,
    margin: 0,
  },
  "phone-unread": {
    story: "workspace-phone--thread-attention",
    crop: ".phone",
    width: 390,
    height: 740,
    hasTouch: true,
    keep: 394,
  },
  "settle-review": {
    story: "workspace-client--thread-menu",
    prepare: async (page) => {
      await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
      await page.getByRole("button", { name: "Settle anyway" }).waitFor();
    },
    crop: "[role=dialog]",
    width: 510,
  },
  "phone-diff": {
    story: "workspace-files-and-changes--phone-diff",
    crop: ".ws-panel",
    width: 390,
    height: 290,
    hasTouch: true,
  },
  "project-picker": {
    story: "workspace-client--project-choice",
    crop: ".project-trigger, [role=menu]",
    width: 960,
    height: 660,
    async prepare(page) {
      await page.locator(".project-trigger").click();
      await page.getByRole("menuitemradio", { checked: true }).waitFor();
    },
  },
  "project-context": {
    story: "workspace-contexts--edit-project",
    crop: ".project-editor",
    width: 540,
  },
  "activity-summary": { story: "workspace-timeline--summary", crop: ".thread-details", width: 400 },
  "turn-timeline": {
    story: "workspace-timeline--drill-down",
    crop: ".time-segments",
    margin: 6,
    width: 455,
  },
  "pinned-phrases": {
    story: "workspace-pinned-phrases--manage",
    crop: ".popup, .composer-frame",
    width: 530,
  },
  dictation: {
    story: "workspace-prompt-tools--speech-preview",
    crop: ".composer, .popup",
    width: 450,
  },
  "dictation-tidied": {
    story: "workspace-prompt-tools--tidied-speech",
    crop: ".composer, .popup",
    width: 450,
  },
  "dictation-review": {
    story: "workspace-prompt-tools--transcript-ready",
    crop: ".composer, .speech-review",
    width: 450,
    prepare: async (page) => {
      await page.getByLabel("Message", { exact: true }).fill("Review this today");
      await page.evaluate(() => {
        const voice = (
          window as unknown as {
            tuki: { dictation: { start: () => Promise<string> } };
          }
        ).tuki.dictation;
        voice.start = () =>
          new Promise((resolve) => {
            document
              .getElementById("prompt")!
              .addEventListener("input", () => resolve("Check the new route."), { once: true });
          });
      });
      await page.getByRole("button", { name: "Dictate" }).click();
      await page.getByLabel("Message", { exact: true }).fill("Review this today.");
      await page.getByText("Dictation ready").waitFor();
    },
  },
  home: {
    story: "workspace-home--projects",
    crop: ".home > *",
    width: 1010,
    height: 800,
  },
  lab: {
    story: "preferences-settings--lab",
    crop: ".prefs-lab",
    width: 690,
    prepare: (page) => page.locator(".prefs-lab").scrollIntoViewIfNeeded(),
  },
  unifier: {
    story: "preferences-context-unifier--select-sources",
    crop: ".dialog",
    width: 610,
    margin: 0,
  },
  providers: {
    story: "workspace-agent-management--detected-providers",
    crop: ".agent-list:nth-child(2) .prefs-field, .agent-search",
    width: 610,
    margin: 10,
  },
  "account-preview": {
    story: "workspace-agent-accounts--preview-warning",
    crop: ".dialog",
  },
  accounts: {
    story: "workspace-agent-management--accounts",
    crop: ".agent-card:first-of-type",
    width: 610,
    margin: 0,
  },
  suggestions: {
    story: "preferences-suggestions--model-choices",
    crop: ".prefs-section",
    width: 690,
  },
  "dictation-choice": {
    story: "workspace-prompt-tools--download-speech",
    crop: ".popup",
    width: 450,
    margin: 6,
  },
  recognizer: {
    story: "preferences-dictation--local-models",
    crop: ".prefs-section",
    width: 590,
    // The story ends on another language. Show the setting the guide recommends.
    prepare: (page) => page.getByLabel("Spoken language").selectOption("auto"),
  },
  publish: { story: "workspace-repository--review-push", crop: ".dialog", width: 540 },
  "tool-panels": {
    story: "workspace-client--two-tool-panels",
    crop: "#desk",
    width: 1080,
    height: 680,
    margin: 0,
  },
  terminal: {
    story: "workspace-terminal--search",
    crop: ".ws-terminal",
    width: 600,
    height: 270,
  },
  commit: {
    story: "workspace-files-and-changes--commit-confirmation",
    crop: ".dialog",
    width: 535,
    margin: 0,
  },
  "edit-file": {
    story: "workspace-files-and-changes--edit-file",
    crop: ".dialog",
    width: 540,
    height: 365,
    margin: 0,
  },
  "browser-comparison": {
    story: "workspace-browser--compare-screenshots",
    crop: ".tuki-browser",
    width: 630,
    height: 470,
  },
  "browser-zoom": {
    story: "workspace-browser--page-zoom",
    crop: ".panel-head, .bp-toolbar, .bp-zoom",
    width: 630,
    height: 370,
  },
  browser: {
    story: "workspace-browser--phone-width",
    crop: ".panel-head, .bp-toolbar, .bp-stage",
    width: 630,
    height: 370,
  },
  "side-chat": {
    story: "workspace-client--side-chat-tabs",
    crop: ".panel-head, .side-actions, .transcript",
    margin: 2,
    width: 495,
    height: 390,
  },
  "session-setup": {
    story: "workspace-client--session-options",
    crop: ".dialog",
    width: 520,
    async prepare(page) {
      await page.getByText("External tools and initial settings").click();
      await page.getByLabel("Additional instructions").fill("Ask me before installing a package.");
    },
  },
  "share-files": {
    story: "workspace-client--share-files",
    crop: ".composer",
    width: 505,
    padding: "15px 0",
    prepare: (page) => page.getByLabel("Destination thread").selectOption("other"),
  },
  "model-effort": {
    padding: "460px 0 0",
    story: "workspace-client--session-controls",
    crop: ".composer, .popup",
    width: 580,
    prepare: (page) => page.getByPlaceholder("Search models").press("Home"),
  },
  "model-scores": {
    story: "workspace-client--coding-scores",
    crop: ".popup",
    margin: 6,
    width: 550,
    prepare: (page) => page.getByRole("combobox").press("Home"),
  },
  "usage-limit": {
    story: "workspace-client--usage-limit",
    crop: ".usage-limit",
    width: 520,
    margin: 3,
  },
  "usage-limit-phone": {
    story: "workspace-client--phone-usage-limit",
    crop: ".usage-limit",
    width: 320,
    margin: 3,
    hasTouch: true,
  },
  delivery: {
    story: "workspace-client--uncertain-delivery",
    crop: ".queued",
    width: 515,
    margin: 3,
  },
  commands: { story: "workspace-client--command-group", crop: ".transcript", width: 510 },
  "linked-commit": {
    story: "workspace-files-and-changes--commit-confirmation",
    async prepare(page) {
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByLabel("Commit message").fill("Update the trail route");
    },
    crop: ".ws-commit",
    width: 450,
    margin: 4,
  },
  "managed-jobs": {
    story: "workspace-project-actions--review",
    crop: ".dialog.project-actions",
    width: 760,
    prepare: refreshJobs,
  },
  "record-action": {
    story: "workspace-project-actions--run-reviewed",
    crop: ".dialog.project-actions",
    width: 760,
    height: 930,
    async prepare(page) {
      await page.getByRole("button", { name: "Refresh project actions" }).click();
      await page.getByLabel("Record local result").selectOption("initial");
      await page.getByLabel("Check scope").selectOption("full");
      await page.getByText("npm test", { exact: true }).waitFor();
    },
  },
  "project-actions": {
    story: "workspace-project-actions--review",
    crop: ".dialog.project-actions",
    width: 760,
  },
  "unattended-runs": {
    story: "workspace-project-actions--allow-unattended-runs",
    crop: ".dialog.project-actions",
    width: 560,
  },
  "sign-in-needed": {
    story: "workspace-agent-failures--sign-in-required",
    crop: ".agent-failure, .composer",
    width: 560,
  },
  "approval-mode": {
    story: "workspace-agent-failures--approval-mode-changed",
    crop: "#storybook-root",
    margin: 0,
    width: 620,
    height: 420,
  },
  archived: {
    story: "workspace-agent-failures--archived",
    crop: ".archived-conversation",
    width: 560,
  },
  "workflow-paused": {
    story: "workspace-workflows--paused-trigger",
    crop: ".workflows .schedule-row",
    width: 620,
  },
  thread: {
    story: "workspace-client--empty-project",
    crop: "#storybook-root",
    width: 1000,
    height: 670,
  },
  approval: { story: "chat-approval--awaiting-decision", crop: ".approval", width: 565 },
  account: { story: "workspace-client--account", crop: ".dialog" },
  "edit-earlier-message": {
    story: "workspace-client--edit-earlier-message",
    crop: ".message-checkpoint",
  },
  "fork-worktree": { story: "workspace-client--fork-worktree", crop: ".message-checkpoint" },
  timeline: { story: "workspace-client--timeline", crop: ".dialog" },
  backups: {
    story: "preferences-settings--backup-review",
    crop: ".backup-review",
    width: 570,
    margin: 4,
    async prepare(page) {
      await page.getByRole("button", { name: "Review backup" }).click();
      await page.getByText("Project paths (1)").click();
      await page.getByText("D:/projects/atlas").waitFor();
    },
  },
  worktree: {
    story: "workspace-worktrees--proposed-checkout",
    crop: ".dialog.worktrees",
    width: 760,
  },
  usage: {
    story: "preferences-usage--tokens",
    crop: ".usage",
    width: 850,
    height: 820,
    margin: 12,
  },
  "thread-settings": {
    story: "preferences-settings--project-override",
    crop: '[data-setting="model"]',
    width: 960,
    height: 850,
    margin: 0,
    async prepare(page) {
      await page.getByLabel("Apply to", { exact: true }).selectOption("");
    },
  },
  settings: {
    story: "preferences-settings--project-override",
    crop: ".settings-header, .settings-shell nav, .settings-detail, .model-picker",
    async prepare(page) {
      await page.getByRole("button", { name: "Default model", exact: true }).click();
      await page.getByPlaceholder("Search models").waitFor();
    },
    width: 960,
    height: 720,
    margin: 0,
  },
  "linked-hosts": {
    story: "preferences-linked-hosts--unlink-confirmation",
    crop: "h3:has(+ .host-control), .host-control, .host-control ~ .host-actions",
    width: 560,
    async prepare(page) {
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("checkbox", { name: "Manage clients" }).check();
      await page.getByRole("button", { name: "Create management link" }).waitFor();
    },
  },
  "phone-access": {
    story: "preferences-phones--revoke-confirmation",
    crop: ".prefs-section",
    width: 360,
    async prepare(page) {
      // Show the paired device, never the invitation QR code.
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("button", { name: "Refresh devices" }).click();
      await page.getByRole("button", { name: "Revoke" }).waitFor();
      await page
        .getByRole("img", { name: "Private phone pairing code" })
        .waitFor({ state: "hidden" });
    },
  },
  "phone-pairing": {
    story: "workspace-phone--pairing",
    crop: ".pair-phone .soft-btn",
    width: 390,
    hasTouch: true,
    margin: 16,
    prepare: (page) => page.getByLabel("Device name").fill("Workshop phone"),
  },
  "phone-watch-access": {
    story: "workspace-phone--watch-access",
    crop: ".phone",
    width: 390,
    height: 490,
    hasTouch: true,
    margin: 0,
  },
  "phone-chat": {
    story: "workspace-phone--conversation",
    crop: ".phone",
    width: 390,
    height: 460,
    hasTouch: true,
    margin: 0,
  },
  html: { story: "chat-html-visual--interactive", crop: ".inline-visual", width: 580, height: 505 },
  contexts: {
    story: "workspace-contexts--local-skills",
    crop: ".context-sections, .context-search, .context-hint, .context-entry",
    width: 405,
  },
  "agent-management": {
    story: "workspace-agent-management--automatic-updates",
    crop: ".agent-card:last-child, .popup",
    width: 750,
    margin: 12,
  },
  "agent-handoff": {
    padding: "460px 0 0",
    story: "workspace-client--agent-handoff",
    keepFocus: false,
    crop: ".composer, .popup",
    width: 680,
    margin: 20,
  },
  continuation: {
    ...composer,
    story: "workspace-client--reviewed-continuation",
    crop: ".composer-area",
    width: 560,
    prepare: (page) =>
      page
        .getByLabel("Continuation instructions")
        .fill("Check the search diff and run the tests before editing any files."),
  },
  "agent-message": {
    story: "workspace-client--decline-message",
    crop: ".message-review",
    width: 680,
  },
  "permission-defaults": {
    story: "workspace-client--global-permissions",
    crop: ".prefs-body",
    width: 760,
  },
  "workspace-tools": {
    story: "workspace-client--revoke-workspace-tools",
    crop: ".thread-details",
    width: 420,
  },
  "prompt-tools": {
    story: "workspace-prompt-tools--file-suggestions",
    crop: ".composer, .slash",
    width: 580,
    padding: "10px 0 0",
    keepFocus: true,
  },
  "queue-review": {
    story: "workspace-client--review-queue",
    crop: ".prompt-queue",
    width: 560,
    margin: 19,
    padding: "20px",
  },
  queue: {
    story: "workspace-client--edit-queue",
    crop: ".prompt-queue",
    width: 560,
    margin: 19,
    padding: "20px",
    keepFocus: true,
    async prepare(page) {
      await page.getByLabel("Edit queued prompt").nth(1).click();
      await page
        .getByLabel("Queued message", { exact: true })
        .fill("Run the tests and tell me which ones failed.");
    },
  },
  "review-merge": {
    story: "workspace-github--merge-confirmation",
    crop: ".gh-panel",
    width: 780,
    height: 1100,
  },
  "review-line": {
    story: "workspace-github--discussion-lines",
    crop: '.gh-panel section[aria-label="New line discussion"]',
    width: 780,
    height: 1700,
    margin: 10,
  },
  "resolve-discussion": {
    story: "workspace-github--resolve-discussion",
    crop: ".gh-panel",
    width: 780,
    height: 1100,
  },
  "review-thread": {
    story: "workspace-github--inline-discussion",
    crop: ".gh-panel details[open]",
    width: 780,
    height: 1700,
    margin: 10,
    async prepare(page) {
      await page.getByRole("button", { name: "Review reply" }).waitFor();
      await page
        .locator(".gh-panel details[open]")
        .evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    },
  },
  "code-checkpoint": {
    story: "workspace-files-and-changes--restore-preview",
    crop: ".ws-checkpoints",
    width: 700,
  },
  "issue-draft": {
    story: "workspace-github--issue-draft",
    crop: ".gh-panel",
    width: 780,
    height: 900,
  },
  "failure-trends": {
    story: "workspace-github--failure-trends",
    crop: ".gh-panel",
    width: 780,
    height: 1050,
  },
  "run-history": {
    story: "workspace-github--run-history",
    crop: ".gh-panel",
    width: 780,
    height: 1050,
  },
  steering: {
    story: "workspace-client--steer-current-turn",
    crop: ".composer",
    margin: 6,
    width: 690,
  },
  checks: {
    story: "workspace-github--live-checks",
    crop: ".gh-panel",
    width: 780,
    height: 1600,
    margin: 20,
    async prepare(page) {
      await page.getByRole("button", { name: /Fix search/ }).click();
      await page.getByText("Tests · success").waitFor();
    },
  },
  "workflow-edit": {
    story: "workspace-workflows--edit-saved",
    crop: ".workflow-editor",
    width: 680,
    height: 1700,
  },
  "switch-host": {
    story: "workspace-phone--linked-computers",
    crop: ".phone",
    width: 320,
    height: 800,
    hasTouch: true,
    margin: 0,
  },
  "tablet-threads": {
    story: "workspace-phone--organized-threads",
    crop: ".phone",
    width: 1080,
    height: 810,
    prepare: async (page) => {
      await page.getByRole("button", { name: "Back to chat" }).click();
      await page.locator(".phone").evaluate((phone) => {
        phone.parentElement!.style.width = "100%";
      });
      await page.locator('.phone[data-split="true"]').waitFor();
      await page
        .locator(".phone strong")
        .filter({ hasText: /^river trail$/ })
        .waitFor();
    },
    hasTouch: true,
    margin: 0,
  },
  "settled-threads": {
    story: "workspace-navigation--snoozed-and-settled",
    crop: ".archive-section",
    width: 820,
    height: 800,
    margin: 0,
  },
  "thread-actions": {
    story: "workspace-client--thread-menu",
    crop: ".sidebar, .popup",
    width: 1080,
    height: 800,
    margin: 0,
  },
  "phone-threads": {
    story: "workspace-phone--organized-threads",
    crop: ".phone",
    width: 375,
    height: 700,
    margin: 0,
  },
  "workflow-editor": {
    story: "workspace-workflow-editor--linked-steps",
    crop: ".workflow-path .is-open, .workflow-add",
    margin: 9,
    width: 565,
    height: 1200,
  },
  workflow: {
    story: "workspace-workflows--review-gate",
    crop: ".workflows .schedule-row",
    width: 555,
  },
  schedule: {
    story: "workspace-scheduled-tasks--new-task",
    crop: ".schedule-form",
    width: 695,
    async prepare(page) {
      await page.getByLabel("Task name", { exact: true }).fill("Morning code review");
      await page
        .locator(".schedule-form textarea")
        .fill(
          "Review the last 24 hours of commits. Flag risky changes and missing tests. Leave the files unchanged.",
        );
      await page.getByRole("button", { name: "On selected days" }).click();
      await page.getByRole("group", { name: "Days of the week" }).waitFor();
    },
  },
};

// No listener or signed-in profile. Every request is served from the build or blocked.
async function localAsset(route: Route) {
  const url = new URL(route.request().url());
  if (url.origin !== origin && url.origin !== site) return route.abort();
  const base = url.origin === site ? website : root;
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = resolve(base, "." + decodeURIComponent(path));
  if (!file.startsWith(base + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return route.fulfill({ status: 404, body: "Missing asset" });
  }
  await route.fulfill({ path: file });
}

// Popups can live outside the composer. Include all selected controls and their margins.
function bounds(elements: Element[], margin: number) {
  const boxes = elements.map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.height);
  if (!boxes.length) throw Error("No visible controls to capture");
  const x = Math.max(0, Math.floor(Math.min(...boxes.map((r) => r.left))) - margin);
  const y = Math.max(0, Math.floor(Math.min(...boxes.map((r) => r.top))) - margin);
  const right = Math.min(innerWidth, Math.ceil(Math.max(...boxes.map((r) => r.right))) + margin);
  const bottom = Math.min(innerHeight, Math.ceil(Math.max(...boxes.map((r) => r.bottom))) + margin);
  return { x, y, width: right - x, height: bottom - y };
}

async function openStory(page: Page, story: string) {
  await page.goto(origin + "/iframe.html?viewMode=story&id=" + story);
  // As in apps/desktop/tests/stories.ts, wait for the play function before interacting.
  await page.waitForFunction(
    () => (window as StoryWindow).__STORYBOOK_PREVIEW__?.currentRender?.phase === "finished",
  );
  const result = await page.evaluate(() => {
    const { channel } = (window as StoryWindow).__STORYBOOK_PREVIEW__.currentRender;
    if (channel.last("playFunctionThrewException")?.length) return;
    return channel.last("storyFinished")?.[0];
  });
  if (result?.storyId !== story || result.status !== "success")
    throw Error("Story failed: " + story);
}

async function capture(page: Page, fixture: Fixture) {
  const { story, width = 820, height = 900, crop, margin = 18, padding, prepare } = fixture;
  await page.setViewportSize({ width, height });
  if (story) await openStory(page, story);
  else await page.goto(site);
  if (padding) await page.addStyleTag({ content: `#storybook-root { padding: ${padding} }` });
  await prepare?.(page);
  if (!fixture.keepFocus) {
    await page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement || active instanceof SVGElement) active.blur();
    });
  }
  await page.mouse.move(width - 1, height - 1);
  for (const selector of crop.split(",")) await page.locator(selector.trim()).first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  const clip = await page.locator(crop).evaluateAll(bounds, margin);
  if (fixture.keep) clip.height = Math.min(clip.height, fixture.keep);
  return page.screenshot({ clip, animations: "disabled" });
}

async function main(names: string[]) {
  const source = names[0] === "--stories" || names[0] === "--website" ? names.shift() : undefined;
  const matches = (fixture: Fixture) =>
    !source || Boolean(fixture.story) === (source === "--stories");
  const defaults = Object.keys(fixtures).filter((name) => matches(fixtures[name]!));
  const selected = [...new Set(names.length ? names : defaults)].map((name) => {
    const fixture = fixtures[name];
    if (!Object.hasOwn(fixtures, name) || !fixture) throw Error("Unknown fixture: " + name);
    if (!matches(fixture)) {
      const task = fixture.story ? "root:capture-docs" : "root:capture-website";
      throw Error("Use moon run " + task + " -- " + name);
    }
    return { name, fixture };
  });
  for (const [needed, file, task] of [
    [
      selected.some(({ fixture }) => fixture.story),
      join(root, "iframe.html"),
      "client:build-storybook",
    ],
    [selected.some(({ fixture }) => !fixture.story), join(website, "index.html"), "website:build"],
  ] as const)
    if (needed && !statSync(file, { throwIfNoEntry: false })?.isFile())
      throw Error("Run moon run " + task + " first.");
  const output = mkdtempSync(join(taskTemp(), "tuki-docs-"));
  console.log(output);
  const browser = await chromium.launch();
  try {
    for (const [hasTouch, shots] of Map.groupBy(selected, ({ fixture }) => !!fixture.hasTouch)) {
      const context = await browser.newContext({
        hasTouch,
        deviceScaleFactor: 2,
        timezoneId: "Europe/London",
        locale: "en-US",
        colorScheme: "dark",
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      context.setDefaultTimeout(10000);
      await context.clock.setFixedTime(new Date("2026-12-04T09:00:00Z"));
      await context.route("**/*", localAsset);
      await context.routeWebSocket("**/*", (socket) => socket.close());
      const page = await context.newPage();
      for (const { name, fixture } of shots) {
        const image = await capture(page, fixture);
        writeFileSync(join(output, name + ".png"), image, { flag: "wx" });
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
