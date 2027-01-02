import assert from "node:assert/strict";
import type { Page } from "@playwright/test";

// New guides need a visible example by default. Keep references and downloads scannable.
const textPages = new Set([
  "nightly",
  "reference/cli",
  "reference/configuration",
  "reference/features",
  "reference/shortcuts",
  "troubleshooting",
]);

const illustratedSections: Record<string, string[]> = {
  "desktop-and-web": ["what-stays-in-sync"],
  "guides/computers": ["link-two-computers", "switch-computers", "start-a-remote-thread"],
  quickstart: ["review-an-edit"],
  "agents/setup": ["choose-an-agent", "sign-in"],
  "agents/models": [
    "choose-a-model-or-mode",
    "sort-models-by-coding-score",
    "change-speed-and-approvals",
    "use-more-than-one-account",
    "try-multiple-accounts-in-preview",
  ],
  "agents/context-unifier": ["choose-what-to-share", "save-project-context"],
  "agents/sessions": ["set-instructions-and-folders", "explore-contexts"],
  "agents/permissions": [
    "review-an-action",
    "answer-a-question",
    "allow-workspace-tools",
    "control-agent-messages",
  ],
  "agents/delegation": [
    "choose-where-the-task-runs",
    "follow-the-result",
    "continue-after-a-restart",
  ],
  "guides/board": [
    "add-a-task",
    "link-tasks-that-wait-for-each-other",
    "compare-time-and-resources",
  ],
  "guides/browser": ["fit-a-wide-page", "read-a-pdf", "compare-two-screenshots", "preview-html"],
  "guides/browser-feedback": ["select-an-element", "review-the-screenshot"],
  "guides/handoffs": ["switch-in-place", "fork-or-rewind"],
  "guides/projects": [
    "create-or-open-a-project",
    "remove-a-project-from-the-list",
    "switch-projects-before-sending",
    "find-linked-resources",
  ],
  "guides/activity": ["read-the-totals", "follow-a-turn"],
  "guides/messages": ["add-files-pull-requests-and-skills", "follow-the-work", "read-a-reply"],
  "guides/plans": ["recover-unsaved-edits", "decline-a-proposed-plan", "if-the-plan-changed"],
  "guides/dictation": [
    "return-to-a-recording-on-windows",
    "choose-how-it-listens",
    "keep-your-exact-words",
  ],
  "guides/prompts": [
    "pin-phrases-you-use-often",
    "save-a-prompt-for-later",
    "choose-where-suggestions-come-from",
  ],
  "guides/attachments": [
    "attach-a-copy",
    "draw-a-sketch",
    "share-a-board",
    "share-files-with-another-thread",
  ],
  "guides/files": ["edit-a-file", "create-rename-or-delete-a-file"],
  "guides/files-and-git": [
    "read-each-change",
    "comment-on-changed-lines",
    "discard-a-working-change",
    "restore-one-agent-edit",
    "commit-a-reviewed-change",
  ],
  "guides/remotes": ["pull-changes", "publish-or-push-a-branch"],
  "guides/merge": ["compare-and-merge-branches", "resolve-a-merge"],
  "guides/github": [
    "draft-a-thread-from-an-issue",
    "follow-checks-from-a-thread",
    "compare-workflow-runs",
    "compare-failure-rates",
  ],
  "guides/reviews": [
    "start-a-line-discussion",
    "review-with-an-agent",
    "reply-to-a-review-thread",
    "resolve-a-discussion",
    "review-and-merge",
  ],
  "guides/usage": ["resume-after-a-usage-limit"],
  "guides/terminal": ["run-tests-beside-a-diff", "copy-and-search-output"],
  "guides/side-chats": [
    "ask-a-side-question",
    "bring-the-answer-back",
    "switch-between-side-chats",
  ],
  "guides/queue": [
    "change-waiting-messages",
    "steer-the-current-turn",
    "follow-a-running-command",
    "resolve-uncertain-delivery",
  ],
  "guides/labels": ["assign-labels", "manage-the-library"],
  "guides/organize-threads": [
    "read-reminders-and-open-requests",
    "run-a-thread-action",
    "snooze-a-thread-or-project",
  ],
  "guides/threads": [
    "review-requests-across-projects",
    "see-every-project-in-home",
    "find-the-right-thread",
    "start-threads-from-a-numbered-reply",
    "set-a-thread-aside",
    "archive-or-delete",
  ],
  "guides/notifications": ["choose-your-alerts"],
  "guides/settings": [
    "find-a-setting",
    "choose-when-replies-appear",
    "choose-a-default-model",
    "try-experimental-features-in-lab",
    "agent-access-and-speech",
  ],
  "guides/project-actions": [
    "save-a-command-as-a-button",
    "allow-unattended-runs",
    "record-a-local-check",
    "manage-builds-and-tests",
  ],
  "guides/workflows": [
    "run-two-reviews-in-parallel",
    "build-your-own-steps",
    "edit-a-saved-workflow",
    "resume-a-paused-trigger",
  ],
  "guides/phone": [
    "pair-your-phone",
    "continue-a-chat",
    "find-pending-requests",
    "disconnect-a-device",
  ],
  "guides/watch": ["turn-it-on", "answer-from-your-wrist"],
};

export async function checkGuideVisuals(page: Page, slug: string) {
  if (slug === "index" || textPages.has(slug)) return;
  const shots = await page.locator("main").evaluate((main) => {
    let section = "";
    const images: Record<string, string[]> = Object.create(null);
    for (const el of main.querySelectorAll<HTMLElement>("h2, img, .guide-flow")) {
      if (el instanceof HTMLHeadingElement) section = el.id;
      else if (
        el.checkVisibility({
          visibilityProperty: true,
          opacityProperty: true,
        }) &&
        el.clientWidth &&
        el.clientHeight
      ) {
        if (el instanceof HTMLImageElement) {
          if (!el.getAttribute("src")?.startsWith("/images/") || !el.alt.trim()) continue;
          (images[section] ??= []).push(el.src);
        } else if (el.querySelectorAll("li").length >= 2) {
          (images[section] ??= []).push(el.innerText);
        }
      }
    }
    return images;
  });
  assert.ok(Object.keys(shots).length, "Show a screenshot or diagram beside the task");
  const used = new Set<string>();
  for (const section of illustratedSections[slug] ?? []) {
    const example = shots[section]?.find((src) => !used.has(src));
    assert.ok(example, "Show a distinct visual in #" + section);
    used.add(example);
  }
}
