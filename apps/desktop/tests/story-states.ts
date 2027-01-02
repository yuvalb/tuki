import assert from "node:assert/strict";
import type { Page } from "@playwright/test";

const confirmations = new Map([
  ["chat-plan-review--remove-comment", "Remove comment"],
  ["workspace-client--dismiss-resource", "Dismiss"],
  ["workspace-client--disconnect-workspace", "Disconnect"],
  ["workspace-client--full-access-confirmation", "Allow full access"],
  ["workspace-client--review-session-deletion", "Permanently delete from agent"],
  ["workspace-client--review-rewind", "Confirm rewind"],
  ["workspace-github--issue-draft", "Open draft"],
  ["workspace-github--merge-confirmation", "Merge pull request"],
  ["workspace-github--confirm-reply", "Post reply"],
  ["workspace-github--confirm-discussion", "Start discussion"],
  ["workspace-github--resolve-discussion", "Resolve discussion"],
  ["workspace-files-and-changes--restore-preview", "Restore file"],
  ["workspace-files-and-changes--remove-diff-comment", "Remove comment"],
  ["workspace-worktrees--removal-confirmation", "Remove checkout"],
  ["workspace-files-and-changes--commit-confirmation", "Confirm commit"],
  ["workspace-git-suggestions--review", "Send to model"],
  ["workspace-git-suggestions--suggested-text", "Use suggestion"],
  ["workspace-scheduled-tasks--delete-confirmation", "Confirm deletion"],
  ["workspace-prompt-tools--review-stash-deletion", "Delete"],
  ["workspace-pinned-phrases--delete-confirmation", "Delete"],
  ["workspace-workflows--delete-confirmation", "Confirm deletion"],
  ["preferences-phones--revoke-confirmation", "Confirm revoke"],
  ["preferences-linked-hosts--unlink-confirmation", "Confirm unlink"],
  ["preferences-linked-hosts--revoke-confirmation", "Confirm revoke"],
  ["preferences-settings--reset-confirmation", "Reset settings"],
  ["preferences-settings--backup-confirmation", "Restore to new profile"],
  ["preferences-context-unifier--stop-confirmation", "Confirm stop"],
  ["workspace-agent-management--remove-account-confirmation", "Remove account"],
]);

const phoneControls = new Set([
  "workspace-git-suggestions--suggested-text",
  "workspace-client--review-queue",
  "workspace-files-and-changes--html-link",
  "chat-reply-suggestions--retry",
  "chat-plan-review--add-comment",
  "chat-plan-review--recover-comment",
  "chat-plan-review--remove-comment",
  "chat-plan-review--changed-plan",
  "workspace-client--edit-approval",
  "workspace-client--incomplete-approval",
  "workspace-client--optional-choices",
  "workspace-home--phone-home",
  "workspace-home--phone-customize",
  "workspace-client--phone-approval",
  "workspace-client--steering-on-phone",
  "workspace-client--narrow-model",
  "workspace-client--narrow-coding-scores",
  "workspace-agent-management--accounts-phone",
  "workspace-client--phone-mixed-directions",
  "preferences-setting-help--warning-on-touch",
  "preferences-settings--project-display-rejected",
  "workspace-files-and-changes--edit-file",
  "workspace-client--empty-phone",
  "workspace-client--phone-project-menu",
  "workspace-whiteboard--on-phone",
  "workspace-whiteboard--read-only-board",
  "workspace-client--unsupported-attachment",
  "workspace-client--phone-usage-limit",
  "workspace-client--phone-uncertain-delivery",
  "workspace-client--more-suggestions",
  "workspace-files-and-changes--phone-diff",
  "workspace-files-and-changes--turn-comparison",
  "workspace-files-and-changes--remove-diff-comment",
  "workspace-agent-failures--phone-sign-in-required",
  "workspace-agent-failures--phone-archived",
  "workspace-agent-failures--phone-approval-mode",
]);

export function checkPhoneLayout(id: string, phone: boolean) {
  if (id.startsWith("workspace-phone--") || phoneControls.has(id))
    assert.ok(phone, id + " requires the phone tag");
}

// Independent of the built index and the reference images. Removing both must still fail.
const required = new Set([
  ...confirmations.keys(),
  ...phoneControls,
  "workspace-publish--hook-failure",
  "chat-message--copied",
  "chat-message--copy-reset",
  "chat-message--remote-thread",
  "chat-plan-review--added",
  "chat-plan-review--lost-reply",
  "chat-plan-review--retry",
  "chat-reply-suggestions--pending",
  "chat-reply-suggestions--review",
  "hosts-remote-thread--computer",
  "hosts-remote-thread--requirements",
  "hosts-remote-thread--started",
  "hosts-switcher--active-host",
  "hosts-switcher--view-only",
  "parrot-scene--thread-scenes",
  "preferences-dictation--download-cancelled",
  "preferences-dictation--download-failed",
  "preferences-dictation--download-progress",
  "preferences-dictation--model-loading",
  "preferences-dictation--read-failed",
  "preferences-dictation--speech-text",
  "preferences-dictation--switched-off",
  "preferences-dictation--update-failed",
  "preferences-linked-hosts--already-revoked",
  "preferences-linked-hosts--control-invitation",
  "preferences-linked-hosts--disabled",
  "preferences-linked-hosts--link",
  "preferences-linked-hosts--management-invitation",
  "preferences-linked-hosts--remove-access",
  "preferences-phones--already-revoked",
  "preferences-phones--linked-workspace",
  "preferences-phones--revoke-offline",
  "preferences-settings--lab",
  "preferences-settings--notifications-denied",
  "preferences-settings--notifications-enabled",
  "preferences-settings--notifications-error",
  "preferences-settings--notifications-pending",
  "preferences-settings--project-display-cleared",
  "preferences-settings--project-display-empty",
  "preferences-settings--project-display-offline",
  "preferences-settings--project-display-pending",
  "preferences-settings--project-display-saved",
  "preferences-settings--saved-palette",
  "preferences-settings--streaming-tokens",
  "preferences-settings--streaming-messages",
  "preferences-settings--streaming-save-failed",
  "preferences-settings--search-settings",
  "preferences-settings--thread-profiler",
  "preferences-usage--missing-reports",
  "workspace-agent-accounts--incompatible-update",
  "workspace-agent-accounts--preview-accepted",
  "workspace-agent-accounts--preview-warning",
  "workspace-agent-failures--approval-mode-changed",
  "workspace-agent-failures--archived",
  "workspace-agent-failures--outdated-agent",
  "workspace-agent-failures--paired-archived",
  "workspace-agent-failures--refused-clear",
  "workspace-agent-failures--retry-hides-the-old-reason",
  "workspace-agent-failures--setup-problem",
  "workspace-agent-failures--sign-in-required",
  "workspace-agent-failures--signed-in-with-queue",
  "workspace-agent-management--accounts",
  "workspace-agent-management--add-account",
  "workspace-agent-management--remove-account",
  "workspace-agent-management--same-sign-in",
  "workspace-browser--capture-failed",
  "workspace-browser--blank",
  "workspace-browser--capturing",
  "workspace-browser--compare-screenshots",
  "workspace-browser--comparison-limit",
  "workspace-browser--comparison-pending",
  "workspace-browser--comparison-rejected",
  "workspace-browser--comparison-retry",
  "workspace-browser--invalid-address",
  "workspace-browser--loading",
  "workspace-browser--offline-preview",
  "workspace-browser--page-zoom",
  "workspace-browser--phone-comparison",
  "workspace-browser--screenshot-attached",
  "workspace-client--account-header",
  "workspace-client--application",
  "workspace-client--attachment-count-limit",
  "workspace-client--attachment-read-failure",
  "workspace-client--attachment-size-limit",
  "workspace-client--coding-scores",
  "workspace-client--comparable-models",
  "workspace-client--copy-failed",
  "workspace-client--delegated-tasks",
  "workspace-client--disconnect-workspace-failed",
  "workspace-client--draft-attachments",
  "workspace-client--empty-project",
  "workspace-client--empty-scratch",
  "workspace-client--first-prompt",
  "workspace-client--large-draft",
  "workspace-client--linked-resources",
  "workspace-client--long-code-match",
  "workspace-client--long-queue",
  "workspace-client--long-subagent-history",
  "workspace-client--manual-task",
  "workspace-client--manual-task-recovery",
  "workspace-client--missing-coding-scores",
  "workspace-client--narrow-account-header",
  "workspace-client--narrow-activity",
  "workspace-client--narrow-tools",
  "workspace-client--paired-workspace",
  "workspace-client--pending-session-setup",
  "workspace-client--plan-approval",
  "workspace-client--project-activity-board",
  "workspace-client--project-activity-timeline",
  "workspace-client--project-choice",
  "workspace-client--project-choice-failed",
  "workspace-client--project-choice-offline",
  "workspace-client--project-dependencies",
  "workspace-client--project-file-switch",
  "workspace-client--queued-workflow",
  "workspace-client--replace-file",
  "workspace-client--restore-file-tab",
  "workspace-client--saved-sessions",
  "workspace-client--scheduled-resume",
  "workspace-client--session-controls",
  "workspace-client--steer-current-turn",
  "workspace-client--steering-rejected",
  "workspace-client--stopping",
  "workspace-client--streamed-browser",
  "workspace-client--survey-diagram",
  "workspace-client--thread-menu",
  "workspace-client--unavailable-tasks",
  "workspace-client--usage-limit",
  "workspace-client--waiting-for-approval",
  "workspace-files-and-changes--create-file",
  "workspace-files-and-changes--discard-review",
  "workspace-files-and-changes--edit-diff-comment",
  "workspace-files-and-changes--preview-file",
  "workspace-files-and-changes--read-only-encoding",
  "workspace-files-and-changes--review-progress",
  "workspace-files-and-changes--save-file",
  "workspace-files-and-changes--stale-diff-comment",
  "workspace-files-and-changes--stale-file",
  "workspace-files-and-changes--stale-review",
  "workspace-github--discussion-lines",
  "workspace-github--failure-trends",
  "workspace-github--live-checks",
  "workspace-github--resolved-discussion",
  "workspace-github--run-history",
  "workspace-home--another-host",
  "workspace-home--answered-elsewhere",
  "workspace-home--layout-rejected",
  "workspace-home--paused-automation",
  "workspace-home--projects",
  "workspace-home--prompt-in-project",
  "workspace-home--prompt-rejected",
  "workspace-home--recover-prompt",
  "workspace-home--saved-layout",
  "workspace-home--turned-off",
  "workspace-icon-picker--keyboard",
  "workspace-navigation--agent-updates",
  "workspace-navigation--thread-attention",
  "workspace-navigation--linked-computers",
  "workspace-navigation--message-search-failed",
  "workspace-navigation--narrow-agent-updates",
  "workspace-navigation--open-project-retry",
  "workspace-navigation--previous-folder-result",
  "workspace-navigation--project-messages",
  "workspace-navigation--switch-search-by-keyboard",
  "workspace-navigation--whiteboard-request",
  "workspace-phone--account-header",
  "workspace-phone--thread-attention",
  "workspace-phone--conversation",
  "workspace-phone--disconnect-confirmation",
  "workspace-phone--disconnect-failed",
  "workspace-phone--disconnect-pending",
  "workspace-phone--disconnect-retry",
  "workspace-phone--disconnected",
  "workspace-phone--linked-computers",
  "workspace-phone--live-timeline",
  "workspace-phone--organized-threads",
  "workspace-phone--speaking",
  "workspace-phone--thread-list",
  "workspace-phone--watch-access",
  "workspace-phone--watch-failure",
  "workspace-phone--watch-pending",
  "workspace-phone--watch-unavailable",
  "workspace-pinned-phrases--add-to-draft",
  "workspace-pinned-phrases--save-failed",
  "workspace-pinned-phrases--send",
  "workspace-pinned-phrases--side-chat-command",
  "workspace-project-actions--allow-unattended-runs",
  "workspace-project-actions--broken-configuration",
  "workspace-project-actions--broken-setup-hook",
  "workspace-project-actions--preview-unavailable",
  "workspace-project-actions--run-project",
  "workspace-project-actions--run-reviewed",
  "workspace-project-actions--unattended-action-missing",
  "workspace-project-actions--unattended-runs-need-review",
  "workspace-project-actions--waiting-for-benchmark",
  "workspace-prompt-tools--exact-pull-request",
  "workspace-prompt-tools--pull-title-search",
  "workspace-prompt-tools--tidied-speech",
  "workspace-prompt-tools--transcript-ready",
  "workspace-repository--conflict",
  "workspace-repository--fast-forward",
  "workspace-repository--phone-rebase",
  "workspace-repository--review-merge",
  "workspace-repository--staged-markers",
  "workspace-scheduled-tasks--created-by-agent",
  "workspace-scheduled-tasks--project-defaults",
  "workspace-scheduled-tasks--waiting-for-agent",
  "workspace-scheduled-tasks--waiting-for-slot",
  "workspace-terminal--no-matches",
  "workspace-terminal--search",
  "workspace-terminal--search-closed",
  "workspace-thread-details--empty",
  "workspace-timeline--drill-down",
  "workspace-timeline--load-failed",
  "workspace-timeline--loading",
  "workspace-timeline--reconnect",
  "workspace-timeline--retry",
  "workspace-timeline--rewound-turn",
  "workspace-timeline--summary",
  "workspace-whiteboard--access-approved",
  "workspace-whiteboard--access-ended",
  "workspace-whiteboard--attach-snapshot",
  "workspace-whiteboard--attaching",
  "workspace-whiteboard--attachment-rejected",
  "workspace-whiteboard--blank",
  "workspace-whiteboard--board-access",
  "workspace-whiteboard--cancel-attaching",
  "workspace-whiteboard--changed-elsewhere",
  "workspace-whiteboard--clear-and-undo",
  "workspace-whiteboard--close-without-room",
  "workspace-whiteboard--keep-private-copy",
  "workspace-whiteboard--keep-this-version",
  "workspace-whiteboard--message-full",
  "workspace-whiteboard--open-other-version",
  "workspace-whiteboard--other-window-unsaved",
  "workspace-whiteboard--owner-away",
  "workspace-whiteboard--owner-offline",
  "workspace-whiteboard--picture-failed",
  "workspace-whiteboard--picture-refused",
  "workspace-whiteboard--request-board",
  "workspace-whiteboard--save-conflict",
  "workspace-whiteboard--save-failed",
  "workspace-whiteboard--saved-sketch",
  "workspace-whiteboard--shared-storage-full",
  "workspace-whiteboard--stop-sharing",
  "workspace-whiteboard--storage-full",
  "workspace-whiteboard--switch-host-while-attaching",
  "workspace-whiteboard--unsaved-thread",
  "workspace-whiteboard--unsaved-while-offline",
  "workspace-whiteboard--unsupported-shape",
  "workspace-whiteboard--waiting-for-access",
  "workspace-workflows--paused-one-time-run",
  "workspace-workflows--paused-trigger",
  "workspace-workflows--waiting-for-agent",
  "workspace-workflows--waiting-for-place",
]);

export function checkStoryInventory(ids: Set<string>) {
  const missing = [...required].filter((id) => !ids.has(id));
  assert.deepEqual(missing, [], "Missing required built states: " + missing.join(", "));
}

const assertions = new Set([
  "toBeVisible",
  "toBeEnabled",
  "toBeDisabled",
  "toBeChecked",
  "toBeInvalid",
  "toBeValid",
  "toBeRequired",
  "toBeInTheDocument",
  "toContainElement",
  "toHaveAccessibleDescription",
  "toHaveAccessibleName",
  "toHaveAttribute",
  "toHaveClass",
  "toHaveDisplayValue",
  "toHaveFocus",
  "toHaveStyle",
  "toHaveTextContent",
  "toHaveValue",
  "toHaveBeenCalled",
  "toHaveBeenCalledExactlyOnceWith",
  "toHaveBeenCalledOnce",
  "toHaveBeenCalledTimes",
  "toHaveBeenCalledWith",
  "toHaveBeenLastCalledWith",
  "toHaveBeenNthCalledWith",
]);

export function checkStoryAssertions(
  id: string,
  calls: readonly { method: string; target?: string }[],
) {
  assert.ok(
    calls.some(
      ({ method, target }) =>
        assertions.has(method) && !["html", "body", "storybook-root"].includes(target ?? ""),
    ),
    id + " needs a successful DOM or action assertion",
  );
}

function onlyCommand(calls: unknown) {
  assert.ok(Array.isArray(calls) && calls.length === 1, "Expected one request");
  const [args] = calls;
  assert.ok(Array.isArray(args) && args.length === 1, "Expected one command");
  return args[0] as unknown;
}

// Check transient results and submitted arguments independently of the final screenshot.
export function checkStoryOutcome(id: string, result: Record<string, unknown>) {
  switch (id) {
    case "workspace-whiteboard--keep-private-copy":
      assert.deepEqual(
        result,
        { attempts: [8, 8], feedback: "Copied", warning: false },
        "Retry copying the drawing without leaving an old warning",
      );
      break;
    case "workspace-github--live-checks": {
      const target = {
        type: "github",
        threadId: "thread",
        repo: "example/project",
        trackedId: undefined,
      };
      assert.deepEqual(
        result,
        {
          lines: [
            { ...target, action: { type: "reviewLines", id: "12", head: "c".repeat(40), page: 1 } },
          ],
          staleDiff: false,
          reviewDraft: "Keep this",
          replyDraft: "Check this branch",
          reviewType: "comment",
          write: [
            {
              ...target,
              action: { type: "write", change: { type: "comment", id: "12", body: "First" } },
            },
          ],
          newer: "Second",
          read: [{ ...target, action: { type: "read", kind: "pull", id: "12" } }],
          staleError: false,
          accepted: "GitHub accepted the action.",
        },
        "Keep reviews and late responses on the intended pull request",
      );
      break;
    }
    case "workspace-client--application":
      assert.deepEqual(
        result,
        {
          discardedCopies: [["map"]],
          neighborOpen: false,
          expiredCopy: "Check the crossing",
          exposed: false,
          expiredMain: "Review the trail map",
          expiredSide: "Check the bridge",
          mainLocked: true,
          sideLocked: true,
          expiredAfterRestore: false,
          previewed: true,
          cancelled: "",
          afterEscape: [],
          composerFocused: true,
          reopened: true,
          removed: "",
          afterRemoval: [],
          draft: "Draft",
          titleReads: 0,
          timestampReads: 0,
          parentReads: 0,
          canArchive: true,
          staleArchiveBlocked: true,
        },
        "Keep neighboring rows stable and block Archive after a later edit",
      );
      break;
    case "workspace-scheduled-tasks--project-defaults":
      assert.deepEqual(
        result,
        {
          roots: ["D:/projects/trails", "D:/projects/shop-docs"],
          available: true,
          unavailable: true,
          selected: "D:/worktrees/shop-test",
          blocked: true,
          requests: [],
          retained: "Report failed tests",
          restored: true,
        },
        "Block the unavailable checkout without losing the task draft",
      );
      break;
    case "chat-reply-suggestions--review":
      assert.deepEqual(result.roots, ["D:/projects/trails", "/projects/maps"]);
      break;
    case "workspace-client--phone-project-menu":
      assert.deepEqual(result.roots, ["", "D:/projects/trails", "D:/projects/woods"]);
      break;
    case "workspace-client--project-choice":
    case "workspace-phone--thread-list": {
      const phone = id === "workspace-phone--thread-list";
      if (phone) {
        assert.equal(result.automated, "D:/trees/forecast");
        assert.deepEqual(result.remaining, ["D:/projects/trails", "D:/projects/atlas"]);
      } else {
        assert.deepEqual(result.roots, ["", "D:/park/trails", "D:/projects/trails"]);
        assert.deepEqual(
          result.beforeChoice,
          [],
          "Cancelling or keeping the current project does nothing",
        );
      }
      assert.deepEqual(
        onlyCommand(result.created),
        {
          type: "newThread",
          root: phone ? "D:/projects/atlas" : "D:/projects/trails",
          provider: null,
          draft: "",
          parentId: null,
        },
        "Open only the selected project",
      );
      break;
    }
    case "workspace-client--first-prompt":
      assert.partialDeepStrictEqual(
        onlyCommand(result.firstPrompt),
        {
          type: "thread",
          threadId: "demo",
          action: {
            type: "submit",
            expectedProvider: "codex",
            expectedModel: "meadow",
            text: "Show the route",
          },
        },
        "Send the first prompt with the selected model",
      );
      break;
    case "chat-plan-review--changed-plan":
      assert.equal(result.staleStepDisabled, true, "Disable adding comments after a step changes");
      assert.equal(result.staleRequests, 0, "Never submit comments on a stale step");
      break;
    case "chat-plan-review--recover-comment":
      assert.deepEqual(
        result,
        {
          discarded: true,
          readOnly: true,
          confirmation: "Keep editing",
          kept: "Check the report",
          canDiscard: true,
        },
        "Keep the recovered comment when discard is cancelled",
      );
      break;
    case "chat-plan-review--added":
      assert.deepEqual(result.blockedRestart, [], "Block restart with an unsaved comment");
      assert.deepEqual(result.allowedRestart, [["restart", "2"]], "Restart once after saving");
      assert.partialDeepStrictEqual(
        onlyCommand(result.append),
        {
          type: "thread",
          threadId: "demo",
          action: {
            type: "appendPlanComments",
            draft: "Keep the report short.",
            comments: [
              {
                source: { type: "current", position: 1, version: "original" },
                feedback: "Plan step 2\n> Run the Rust tests\nInclude the integration tests.",
              },
            ],
          },
        },
        "Append the reviewed step to the original draft",
      );
      break;
    case "workspace-whiteboard--board-access":
      assert.deepEqual(
        result.grants,
        [["demo", { type: "grant", id: "request", revision: "one", access: "edit" }]],
        "Grant edit access to the requested board",
      );
      break;
    case "workspace-whiteboard--cancel-attaching":
      assert.equal(result.rendering, true, "Hold the picture until cancellation");
      assert.equal(result.attachmentCount, 0, "Do not attach the cancelled picture");
      break;
    case "workspace-files-and-changes--preview-file": {
      const garden = ["D:/projects/garden", { type: "document", path: "index.html" }, undefined];
      assert.deepEqual(result.refresh, garden);
      assert.deepEqual(result.browse, [
        "D:/projects/orchard",
        { type: "files", path: "" },
        undefined,
      ]);
      assert.deepEqual(result.returned, garden);
      assert.equal(result.staleDialog, false);
      assert.equal(result.linked, true);
      assert.equal(result.staleError, false);
      assert.deepEqual(result.attachments, [["index.html"]], "Attach the selected file");
      assert.deepEqual(
        result.previews,
        [["<h1>Garden plan</h1>", "index.html"]],
        "Preview the selected HTML",
      );
      break;
    }
    case "workspace-files-and-changes--html-link":
      assert.deepEqual(
        result,
        { launches: 1, previews: 0 },
        "Run the project without previewing it",
      );
      break;
    case "workspace-project-actions--run-project":
      assert.deepEqual(
        result,
        { operations: ["inspect"], launches: 0 },
        "Reject the external address before launch",
      );
      break;
    case "workspace-client--streamed-browser":
      assert.deepEqual(
        result,
        { connecting: 0, back: [[{ type: "back", id: "acp" }]], stopped: 1, removed: 1, active: 1 },
        "Keep one stream after reopening",
      );
      break;
    case "workspace-browser--blank":
      assert.deepEqual(result.opened, [["https://example.org/first"]]);
      assert.equal(result.continued, "https://example.org/next/details");
      break;
    case "workspace-browser--invalid-address":
      assert.deepEqual(result.navigation, [
        [{ type: "navigate", id: "chart", url: "https://example.org/first" }],
      ]);
      assert.equal(result.address, "https://example.org/first");
      break;
    case "workspace-browser--offline-preview":
      assert.deepEqual(result.sourceTab, ["chart"]);
      assert.equal(result.afterLateSource, "");
      assert.deepEqual(
        result.renders,
        [[{ type: "render", html: "<h1>Visits</h1>", title: undefined }]],
        "Render the edited HTML",
      );
      assert.equal(result.retainedHtml, "<h1>Visits</h1>", "Keep HTML after rejection");
      break;
    case "workspace-prompt-tools--transcript-ready":
      assert.deepEqual(
        result,
        { pendingDraft: "Review this today", sends: 0 },
        "Wait for review before applying the transcript",
      );
      break;
    case "workspace-thread-details--empty":
      assert.deepEqual(
        onlyCommand(result.linked),
        {
          type: "newSideChat",
          parentId: "route",
          handoffPosition: undefined,
          draft: "",
          command: null,
        },
        "Send the side chat to its linked parent",
      );
      assert.deepEqual(result.local, [], "Never send the side chat locally");
      assert.equal(result.linkedError, "Error: Cannot create side chat");
      assert.equal(result.localError, "Local error");
      break;
    case "workspace-browser--comparison-retry":
      assert.deepEqual(
        result.captures,
        [
          [
            { name: "Before.png", mimeType: "image/png", frame: "before" },
            { name: "After.png", mimeType: "image/png", frame: "after" },
          ],
        ],
        "Attach both frames in one edit",
      );
      break;
    case "workspace-navigation--open-project-retry":
      assert.deepEqual(result.submitted, [["C:/Projects/Trail maps"]], "Submit the unquoted path");
      assert.equal(
        result.retained,
        '"C:/Projects/Trail maps"',
        "Keep the quoted path after rejection",
      );
      break;
    case "chat-message--copied":
    case "chat-message--copy-reset":
      assert.deepEqual(
        result.clipboard,
        [["The **trail map** is ready."]],
        "Copy the original Markdown",
      );
      assert.equal(result.feedback, "Copied", "Acknowledge the copy before resetting");
      break;
    case "workspace-client--long-code-match":
      assert.ok(
        typeof result.codeScroll === "number" && result.codeScroll > 0,
        "Scroll inside the code block",
      );
      break;
    case "workspace-client--survey-diagram":
      assert.equal(result.fit, "true", "Fit the diagram to the window");
      assert.equal(
        result.source,
        "flowchart LR\nA[Survey] --> B[Review]",
        "Show the diagram source",
      );
      break;
    case "workspace-client--waiting-for-approval":
      assert.equal(result.approvalStatus, "Waiting for approval", "Show status inside the request");
      assert.deepEqual(
        onlyCommand(result.cancellation),
        {
          type: "thread",
          threadId: "demo",
          handoffPosition: undefined,
          action: { type: "respond", requestId: "file", optionId: null },
        },
        "Cancel only the file request",
      );
      break;
    case "workspace-client--attachment-count-limit":
      assert.deepEqual(result.sizes, Array(8).fill(4), "Select eight small files");
      break;
    case "workspace-client--attachment-size-limit":
      assert.deepEqual(result.sizes, [512 * 1024 * 1024 + 1], "Select one large file");
      break;
  }
}

export async function checkStoryResult(page: Page, id: string) {
  const { expect } = await import("@playwright/test");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const alert = page.getByRole("alert");
  const confirm = confirmations.get(id);
  if (confirm) return expect(button(confirm)).toBeEnabled();
  switch (id) {
    case "workspace-publish--hook-failure":
      await expect(alert).toContainText("Check tree names");
      await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Update the orchard");
      await expect(page.getByRole("textbox", { name: "Description" })).toHaveValue("Plant trees");
      return expect(button("Commit, push and open pull request")).toBeEnabled();
    case "workspace-home--recover-prompt":
      await expect(page.getByRole("textbox", { name: "Home prompt · trails" })).toHaveValue(
        "Check tides\nand wind",
      );
      return expect(
        button("Discard local copy · Unsaved edits · Home prompt · trails"),
      ).toBeEnabled();
    case "workspace-prompt-tools--pull-title-search":
      await expect(
        page.getByRole("textbox", { name: "Search open pull requests by title" }),
      ).toHaveValue("keyboard");
      return expect(
        page.getByRole("option", { name: /#72 Restore keyboard shortcuts/ }),
      ).toHaveAttribute("aria-selected", "true");
    case "workspace-github--discussion-lines":
      return expect(page.getByRole("textbox", { name: "Line comment" })).toHaveValue(
        "Can we reuse this result?",
      );
    case "workspace-github--resolved-discussion":
      await expect(page.getByText(/Resolved/)).toBeVisible();
      return expect(button("Review resolution")).toHaveCount(0);
    case "workspace-client--steer-current-turn":
    case "workspace-client--steering-rejected":
      await expect(button("Steer")).toBeEnabled();
      await expect(button("Stop")).toHaveCount(0);
      return expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
        "Check only the changed tests.",
      );
    case "workspace-client--manual-task":
      await expect(button("Pending")).toBeDisabled();
      return expect(button("Create draft")).toBeEnabled();
    case "workspace-client--manual-task-recovery":
      await expect(button("Create draft")).toHaveCount(0);
      await expect(alert).toHaveCount(0);
      await expect(button("Continue")).toBeEnabled();
      return expect(button("Close task")).toBeFocused();
    case "workspace-client--narrow-activity":
      await expect(alert).toContainText("Tasks changed.");
      await expect(button("Create task")).toBeEnabled();
      return expect(button("Close task")).toBeFocused();
    case "workspace-client--project-activity-board":
      await expect(page.getByRole("button", { name: "Trace impact" })).toBeVisible();
      return expect(
        page.getByRole("region", { name: "Release checks" }).getByText("14%"),
      ).toBeVisible();
    case "workspace-client--project-activity-timeline":
      await expect(page.getByRole("img", { name: "GPU utilization" })).toBeVisible();
      return expect(
        page.getByRole("region", { name: "Release checks" }).getByText("Audit redirects"),
      ).toBeVisible();
    case "workspace-client--project-dependencies":
      await expect(page.getByText(/Blocked by 1/)).toBeVisible();
      return expect(
        page.getByRole("button", { name: /Remove blocker Check route permissions/ }),
      ).toBeEnabled();
    case "workspace-prompt-tools--exact-pull-request":
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
        "Review this #42",
      );
      return expect(
        page.getByRole("option", { name: /#42 Restore keyboard shortcuts/ }),
      ).toHaveAttribute("aria-selected", "true");
    case "workspace-github--failure-trends":
      await expect(page.getByText("Failure rate up 50 percentage points")).toBeVisible();
      return expect(page.getByRole("link", { name: /#41 · Attempt 2/ })).toHaveAttribute(
        "href",
        "https://github.com/example/project/actions/runs/41/attempts/2",
      );
    case "workspace-github--run-history":
      await expect(page.getByText("50% pass rate · 1 passed, 1 failed")).toBeVisible();
      return expect(page.getByRole("link", { name: "Open run #41 on GitHub" })).toHaveAttribute(
        "href",
        "https://github.com/example/project/actions/runs/41/attempts/2",
      );
    case "preferences-usage--missing-reports": {
      const slider = page.getByRole("slider");
      await expect(slider).toHaveAttribute("aria-valuetext", /No report/);
      await expect(page.locator(".usage-lines path").first()).toHaveAttribute("d", "M0 100H100");
      await expect(page.locator(".usage-point")).toHaveCount(1);
      await slider.press("ArrowRight");
      const tooltip = page.locator(".usage-cursor output");
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText(/, 37% used$/);
      await slider.press("ArrowLeft");
      await expect(tooltip).toHaveText(/No report$/);
      return slider.blur();
    }
    case "workspace-client--waiting-for-approval":
    case "workspace-client--phone-approval": {
      const approval = page.getByRole("group", { name: "Approval required" });
      await expect(approval.getByRole("status")).toHaveText("Waiting for approval");
      return expect(approval.getByRole("button", { name: "Allow once" })).toBeInViewport({
        ratio: 1,
      });
    }
    case "workspace-client--session-controls":
      await expect(page.locator('[cmdk-item][aria-current="true"] .model-check')).toBeVisible();
      return expect(
        page.getByRole("option", { name: "River 3.0" }).locator(".model-check"),
      ).toHaveCount(0);
    case "workspace-client--coding-scores":
      await expect(
        page.getByRole("button", { name: "Sort by coding score", pressed: true }),
      ).toBeVisible();
      return expect(page.getByRole("option", { name: "Lake 5.0" })).toContainText("No score");
    case "workspace-client--missing-coding-scores":
      return expect(page.getByRole("status")).toContainText("Couldn’t check for new scores");
    case "workspace-files-and-changes--stale-diff-comment":
      return expect(alert).toContainText("This change is out of date");
    case "chat-reply-suggestions--review":
      return expect(button("Start 1 thread")).toBeEnabled();
    case "chat-reply-suggestions--pending":
      return expect(button("Starting…")).toBeDisabled();
    case "chat-reply-suggestions--retry":
      return expect(button("Retry failed")).toBeEnabled();
    case "chat-plan-review--recover-comment":
      await expect(page.getByRole("textbox", { name: /Unfinished comment/ })).toHaveValue(
        "Check the report",
      );
      return expect(
        button("Discard local copy · Unsaved edits · Unfinished comment · Plan step 2"),
      ).toBeInViewport({ ratio: 1 });
    case "chat-plan-review--changed-plan":
      await expect(page.getByRole("checkbox")).not.toBeChecked();
      return expect(button("Add to draft")).toBeDisabled();
    case "workspace-client--account-header":
      return expect(page.getByRole("group", { name: "Thread account" })).toHaveText("Work");
    case "workspace-client--narrow-account-header":
      return expect(page.getByRole("group", { name: "Thread account" })).toHaveText(
        "Work on the coastal trail",
      );
    case "workspace-phone--account-header":
      await expect(button("Threads")).toBeFocused();
      await expect(page.locator("strong").filter({ hasText: /^river trail$/ })).toBeVisible();
      return expect(page.getByRole("group", { name: "Thread account" })).toHaveText("Personal");
    case "workspace-agent-management--accounts":
    case "workspace-agent-management--accounts-phone":
      await expect(button("Sign in to Work")).toBeVisible();
      return expect(page.getByRole("button", { name: /^New thread/ })).toHaveCount(0);
    case "workspace-agent-accounts--incompatible-update":
      return expect(
        page.getByText(
          "This agent’s current version or settings can’t run added accounts. Rename or remove them in the desktop app.",
          { exact: true },
        ),
      ).toBeVisible();
    case "workspace-agent-accounts--preview-warning":
      await expect(page.getByText("Check the active sign-in after opening it.")).toBeVisible();
      await expect(
        page.getByText(/A shared sign-in or API key can send messages under the wrong account/),
      ).toBeVisible();
      await expect(page.getByRole("checkbox")).not.toBeChecked();
      return expect(button("Add and sign in")).toBeDisabled();
    case "workspace-agent-accounts--preview-accepted":
      return expect(page.getByRole("checkbox")).toBeChecked();
    case "workspace-navigation--project-messages":
      return expect(page.getByRole("option")).toContainText("Take the north ridge before sunrise.");
    case "workspace-client--linked-resources":
      return expect(page.getByText("Offline map guide")).toBeVisible();
    case "chat-html-visual--interactive": {
      const visual = page.frameLocator('iframe[title="Test progress"]');
      await expect(visual.getByRole("heading", { name: "Completed checks" })).toBeVisible();
      await expect(visual.getByRole("slider", { name: "Checks" })).toHaveValue("24");
      return expect(visual.getByRole("progressbar")).toHaveAttribute("value", "24");
    }
    case "workspace-client--narrow-tools":
      return expect(page.getByRole("menuitem", { name: /Files/ })).toBeVisible();
    case "workspace-client--draft-attachments":
      return expect(button("Review attachment 2 west.txt text/plain · 2 bytes")).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    case "workspace-client--review-queue":
      return expect(page.getByRole("listitem")).toHaveText([
        "South.txt · text/plain · 2 bytes",
        "Pasted image · image/png · 3 bytes",
      ]);
    case "workspace-client--long-queue":
      return expect(button("Show all 4 queued messages")).toHaveAttribute("aria-expanded", "false");
    case "preferences-settings--search-settings":
      await expect(page.getByRole("slider")).toBeVisible();
      return expect(page.getByRole("heading", { name: "Lab" })).toHaveCount(0);
    case "workspace-client--mixed-directions":
    case "workspace-client--phone-mixed-directions":
      await expect(page.locator(".bubble")).toHaveCSS("direction", "rtl");
      await expect(page.locator(".prose h2")).toHaveCSS("direction", "rtl");
      await expect(page.locator(".prose pre")).toHaveCSS("direction", "ltr");
      return expect(page.locator(".prompt-decoration")).toHaveCSS("unicode-bidi", "plaintext");
    case "workspace-client--restore-file-tab":
      return expect(button("File tab notes.txt")).toHaveAttribute("aria-pressed", "true");
    case "workspace-client--project-file-switch":
      await expect(button("Edit file")).toHaveCount(0);
      return expect(alert).toContainText("File no longer exists.");
    case "preferences-setting-help--warning-on-touch":
      return expect(page.getByRole("tooltip")).toContainText("Current runs finish");
    case "preferences-phones--linked-workspace":
      await expect(button("Pair local browser")).toHaveCount(0);
      return expect(button("Pair web browser")).toBeEnabled();
    case "preferences-settings--lab":
      for (const feature of ["Workflows", "Scheduled tasks"]) {
        await expect(button(feature + " warning")).toHaveAccessibleDescription(
          /edit files and use agent credits unattended/,
        );
      }
      return expect(page.getByRole("region", { name: "Lab" })).not.toContainText(
        "These features are experimental.",
      );
    case "preferences-linked-hosts--management-invitation":
      await expect(button("Copy host link")).toHaveCount(0);
      return expect(page.getByRole("status")).toContainText("Previous link still active");
    case "preferences-phones--already-revoked":
    case "preferences-linked-hosts--already-revoked":
      await expect(button("Revoke")).toBeEnabled();
      await expect(page.getByText(/sample-2/)).toBeVisible();
      return expect(page.getByRole("status")).toContainText("was already removed");
    case "preferences-phones--revoke-offline":
      await expect(button("Pair a phone")).toHaveCount(0);
      return expect(button("Revoke")).toBeEnabled();
    case "workspace-client--paired-workspace":
      await expect(button("Terminal")).toHaveCount(0);
      await expect(button("Browser")).toHaveCount(0);
      return expect(button("Stage src/test.ts")).toBeEnabled();
    case "workspace-client--disconnect-workspace-failed":
      return expect(alert).toContainText("Check Phone access on your computer.");
    case "workspace-files-and-changes--discard-review":
      return expect(button("Discard changes")).toBeEnabled();
    case "workspace-files-and-changes--create-file":
      await expect(page.getByLabel("File name")).toHaveValue("garden.md");
      return expect(button("Create file")).toBeEnabled();
    case "workspace-files-and-changes--read-only-encoding":
      await expect(page.getByText(/not UTF-8/)).toBeVisible();
      return expect(button("Edit file")).toHaveCount(0);
    case "workspace-repository--review-merge":
      return expect(button("Confirm merge")).toBeEnabled();
    case "workspace-repository--staged-markers":
      await expect(alert).toContainText("routes.txt");
      return expect(button("Review markers")).toBeEnabled();
    case "workspace-repository--phone-rebase":
      await expect(button("Abort merge")).toHaveCount(0);
      return expect(button("Keep replayed commit")).toBeEnabled();
    case "workspace-repository--conflict":
      await expect(button("Abort merge")).toBeEnabled();
      return expect(button("Complete merge")).toBeDisabled();
    case "workspace-repository--fast-forward":
      await expect(page.getByText(/3 behind/)).toBeVisible();
      return expect(button("Pull")).toBeEnabled();
    case "workspace-files-and-changes--save-file":
      return expect(page.getByLabel("File contents", { exact: true })).toContainText("Updated");
    case "workspace-files-and-changes--stale-file":
      await expect(alert).toContainText("File changed.");
      return expect(page.getByLabel("Edit file contents")).toContainText("Updated");
    case "workspace-pinned-phrases--side-chat-command":
      await expect(page.getByText(/Remove \/side to send here/)).toBeVisible();
      return expect(button("Send message")).toBeDisabled();
    case "workspace-pinned-phrases--send":
      return expect(button("What have we done so far?")).toBeEnabled();
    case "workspace-pinned-phrases--add-to-draft":
      return expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(
        "Fix the route What have we done so far?",
      );
    case "workspace-icon-picker--keyboard":
      return expect(page.getByRole("gridcell", { selected: true })).toHaveAccessibleName(
        "Rotate ccw clock",
      );
    case "workspace-pinned-phrases--save-failed":
      await expect(alert).toContainText("Another phrase uses this shortcut");
      return expect(button("Pin phrase")).toBeEnabled();
    case "workspace-browser--compare-screenshots":
      await expect(page.getByRole("img", { name: "Before screenshot" })).toBeVisible();
      await expect(page.getByRole("img", { name: "After screenshot" })).toBeVisible();
      return expect(button("Attach both")).toBeEnabled();
    case "workspace-browser--phone-comparison":
      await expect(button("After")).toHaveAttribute("aria-pressed", "true");
      return expect(page.getByRole("img", { name: "After screenshot" })).toBeVisible();
    case "workspace-browser--comparison-retry":
      return expect(button("Compare with current")).toBeEnabled();
    case "workspace-browser--comparison-limit":
      return expect(alert).toContainText("eight files");
    case "workspace-browser--comparison-pending":
      return expect(button("Capturing…")).toBeDisabled();
    case "workspace-browser--comparison-rejected":
      return expect(alert).toContainText("Check the draft");
    case "workspace-browser--page-zoom":
      await expect(button("50% Reset zoom")).toHaveText("50%");
      return expect(button("Fit to width")).toHaveAttribute("aria-pressed", "true");
    case "workspace-browser--loading":
      await expect(button("Stop loading")).toBeEnabled();
      return expect(button("Attach screenshot to draft")).toBeDisabled();
    case "workspace-browser--capturing":
      return expect(button("Capturing screenshot")).toBeDisabled();
    case "workspace-browser--screenshot-attached":
      return expect(button("Preview Pasted image").locator("img")).toHaveAttribute(
        "src",
        /^data:image\/png;base64,.+/,
      );
    case "workspace-browser--capture-failed":
      return expect(alert).toContainText("Could not attach the screenshot");
    case "workspace-browser--invalid-address":
      return expect(page.getByLabel("Browser address")).toHaveJSProperty(
        "validationMessage",
        "Enter an HTTP or HTTPS address, for example localhost:3000.",
      );
    case "workspace-terminal--search":
      return expect(page.getByRole("searchbox")).toHaveValue("Check");
    case "workspace-terminal--no-matches":
      return expect(page.getByRole("status")).toHaveText("No matches");
    case "workspace-terminal--search-closed":
      return expect(page.locator(".xterm-helper-textarea")).toBeFocused();
    case "preferences-settings--thread-profiler": {
      const profiler = page.getByRole("switch", { name: "Thread profiler" });
      await expect(profiler).toHaveAccessibleDescription(/keeps recording timing data/);
      return expect(profiler).toBeChecked();
    }
    case "workspace-timeline--summary":
      await expect(page.getByRole("img")).toHaveAccessibleName(
        "Agent worked 10s, Waited on you 10s",
      );
      await expect(page.getByRole("img").locator("span")).toHaveCount(2);
      return expect(button("Open timeline")).toBeEnabled();
    case "workspace-timeline--drill-down":
      await expect(page.getByRole("list", { name: "Turn timeline" })).toBeVisible();
      await expect(page.getByRole("button", { name: /Run route tests .*completed/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /Run map tests .*completed/ })).toBeVisible();
      return expect(button("Jump to prompt")).toBeEnabled();
    case "workspace-timeline--loading":
      return expect(page.getByRole("status")).toContainText("Loading timing data");
    case "workspace-timeline--load-failed":
      await expect(alert).toContainText("Couldn’t load timing data");
      return expect(button("Retry")).toBeEnabled();
    case "workspace-timeline--retry":
      await expect(button("Retry")).toHaveCount(0);
      return expect(page.getByText("No timing data")).toBeVisible();
    case "workspace-timeline--rewound-turn":
      await expect(page.getByText(/no longer in the thread/)).toBeVisible();
      return expect(button("Jump to prompt")).toHaveCount(0);
    case "workspace-timeline--reconnect":
      return expect(page.getByRole("row", { name: /Execute 8s combined 5s 25% 2/ })).toBeVisible();
    case "workspace-phone--live-timeline":
      await expect(page.getByRole("region", { name: "Timeline" })).toContainText("In progress");
      await expect(page.getByRole("button", { name: /Run the full route.*paused/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /Read failed 0s/ })).toBeVisible();
      return expect(button("Back to chat")).toBeEnabled();
    case "workspace-files-and-changes--review-progress":
      await expect(page.getByText("Staged / routes.txt")).toBeVisible();
      await expect(button("Next unread")).toBeEnabled();
      await expect(page.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
      return expect(page.getByText("1/3 reviewed")).toBeVisible();
    case "workspace-files-and-changes--stale-review":
      await expect(page.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
      return expect(alert).toContainText("This diff changed");
    case "workspace-files-and-changes--phone-diff":
      await expect(page.getByLabel("File contents")).toContainText("+Garden");
      await expect(button("Comment on added line 1")).toBeEnabled();
      await expect(page.getByRole("status")).toContainText("Added comments to your draft");
      return expect(button("Stage routes.txt")).toHaveCount(0);
    case "workspace-phone--conversation":
      await expect(page.getByText("Disconnect this device?")).toHaveCount(0);
      return expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    case "workspace-phone--watch-access":
      return expect(button("Watch and widgets On")).toHaveAttribute("aria-pressed", "true");
    case "workspace-phone--watch-pending":
      return expect(page.getByRole("button", { name: /Watch and widgets/ })).toBeDisabled();
    case "workspace-phone--speaking":
      await expect(button("Paragraphs")).toHaveAttribute("aria-pressed", "true");
      return expect(button("Stop reading")).toBeEnabled();
    case "workspace-phone--watch-failure":
      return expect(alert).toContainText("Could not update watch access");
    case "workspace-phone--watch-unavailable":
      return expect(button("Read latest reply")).toBeDisabled();
    case "workspace-phone--disconnect-confirmation":
      return expect(button("Disconnect")).toBeEnabled();
    case "workspace-phone--disconnect-pending":
      await expect(button("Cancel")).toBeDisabled();
      return expect(button("Disconnecting…")).toBeDisabled();
    case "workspace-phone--disconnect-failed":
      await expect(alert).toContainText("Check Phone access on your computer.");
      return expect(button("Try again")).toBeEnabled();
    case "workspace-phone--disconnected":
    case "workspace-phone--disconnect-retry":
      return expect(button("Pair device")).toBeDisabled();
    case "preferences-dictation--model-loading":
      return expect(page.getByRole("tooltip")).toContainText("unloads after 5 minutes");
    case "preferences-dictation--switched-off":
      return expect(
        page.getByRole("switch", { name: "Dictation on this device" }),
      ).not.toBeChecked();
    case "preferences-dictation--download-progress":
      return expect(
        page.getByRole("progressbar", { name: "Downloading Multilingual" }),
      ).toHaveAttribute("value", "42");
    case "preferences-dictation--download-cancelled":
      return expect(page.getByLabel("Install Multilingual")).toBeEnabled();
    case "preferences-dictation--download-failed":
    case "preferences-dictation--update-failed":
      return expect(alert).toContainText("Could not update dictation");
    case "preferences-dictation--read-failed":
      return expect(alert).toContainText("Could not read dictation settings");
    case "preferences-settings--streaming-tokens":
      return expect(button("Tokens")).toHaveAttribute("aria-pressed", "true");
    case "preferences-settings--streaming-messages":
      return expect(button("Messages")).toHaveAttribute("aria-pressed", "true");
    case "preferences-settings--streaming-save-failed":
      await expect(button("Paragraphs")).toHaveAttribute("aria-pressed", "true");
      return expect(alert).toContainText("Could not save streaming mode");
    case "preferences-settings--notifications-pending":
      await expect(button("Off")).toBeDisabled();
      await expect(button("Needs attention")).toBeDisabled();
      return expect(button("Attention and finished turns")).toBeDisabled();
    case "preferences-settings--notifications-enabled":
      return expect(button("Attention and finished turns")).toHaveAttribute("aria-pressed", "true");
    case "preferences-settings--notifications-denied":
      return expect(alert).toContainText("Allow notifications in your browser");
    case "preferences-settings--notifications-error":
      return expect(alert).toContainText("Check your system settings");
    case "preferences-settings--project-display-saved":
      await expect(page.getByRole("radio", { name: "Rocket" })).toBeChecked();
      return expect(page.locator('#display-project option[value="maps"]')).toHaveText(
        /^Launch map/,
      );
    case "preferences-settings--project-display-cleared":
      await expect(page.getByRole("radio", { name: "Default folder" })).toBeChecked();
      return expect(page.locator('#display-project option[value="maps"]')).toHaveText(/^Atlas/);
    case "preferences-settings--project-display-pending":
      await expect(button("Saving…")).toBeDisabled();
      return expect(page.getByLabel("Display name")).toBeDisabled();
    case "preferences-settings--project-display-rejected":
      await expect(alert).toContainText("This project is no longer available.");
      await expect(page.getByLabel("Display name")).toHaveValue("Field maps");
      return expect(button("Save changes")).toBeEnabled();
    case "preferences-settings--project-display-offline":
      await expect(page.getByRole("radio", { name: "Saved icon ME" })).toBeChecked();
      return expect(button("Save changes")).toBeDisabled();
    case "preferences-settings--project-display-empty":
      return expect(page.getByText("Open a project to customize its name and icon.")).toBeVisible();
    case "workspace-client--empty-project":
    case "workspace-client--empty-scratch":
    case "workspace-client--empty-phone":
      await expect(page.locator(".welcome h1")).toHaveText(
        id === "workspace-client--empty-scratch" ? "What’s on your mind?" : "trails",
      );
      if (id === "workspace-client--empty-scratch")
        await expect(page.locator(".welcome h1 button")).toHaveCount(0);
      else await expect(page.locator(".welcome h1 button")).toBeEnabled();
      await expect(page.locator(".composer-area > .composer ~ *")).toHaveCount(0);
      await expect(page.locator(".prompt-grass path").first()).toBeVisible();
      return expect(page.locator(".welcome .parrot-head")).toBeVisible();
    case "workspace-client--project-choice":
      return expect(page.locator(".welcome h1 button")).toHaveAccessibleName("Trails");
    case "workspace-client--project-choice-failed":
      await expect(alert).toContainText("Could not open a new folder.");
      return expect(button("Remove attachment, notes.txt")).toBeVisible();
    case "workspace-client--project-choice-offline":
      return expect(page.locator(".welcome h1 button")).toBeDisabled();
    case "workspace-client--phone-project-menu": {
      const menu = page.getByRole("menu", { name: "New thread in project" });
      await expect(menu.getByRole("menuitemradio", { name: "Trails" })).toBeChecked();
      return expect(menu.getByRole("menuitemradio", { name: "Trails" })).toContainText("🚀");
    }
    case "workspace-client--attachment-read-failure":
      await expect(alert).toContainText("Could not read the attachment.");
      return expect(page.locator(".welcome h1 button")).toBeEnabled();
    case "workspace-client--unsupported-attachment":
      return expect(alert).toContainText("Choose a file of up to 512 MiB.");
    case "workspace-client--more-suggestions":
      await expect(button("Thread options")).toBeVisible();
      return expect(
        page.getByRole("menuitem", { name: "Review attachment · 1 attached" }),
      ).toBeVisible();
    case "workspace-client--attachment-count-limit":
      return expect(alert).toContainText("Attach up to eight files.");
    case "workspace-client--attachment-size-limit":
      return expect(alert).toContainText("Choose a file of up to 512 MiB.");
    case "workspace-navigation--agent-updates":
      return expect(button("Confirm delete")).toBeEnabled();
    case "workspace-navigation--narrow-agent-updates":
      return expect(button("Undo Send shortcut")).toBeEnabled();
    case "workspace-scheduled-tasks--created-by-agent":
      return expect(button("Check tests")).toBeEnabled();
    case "preferences-linked-hosts--disabled":
      return expect(alert).toContainText("TUKI_LINKED_HOSTS=1");
    case "workspace-whiteboard--board-access":
      await expect(page.locator(".board-access")).not.toContainText("north");
      return expect(page.getByLabel("Access for Route planner")).toHaveValue("edit");
    case "workspace-whiteboard--request-board":
      return expect(button("Request access")).toBeEnabled();
    case "workspace-whiteboard--waiting-for-access":
      return expect(button("Leave board")).toBeEnabled();
    case "workspace-whiteboard--owner-offline":
      return expect(button("Turn off agent access")).toBeEnabled();
    case "workspace-whiteboard--read-only-board":
      return expect(button("Clear")).toBeDisabled();
    case "workspace-whiteboard--save-conflict":
      await expect(alert).toContainText("Someone else saved a newer version");
      return expect(button("Keep in private sketch")).toBeEnabled();
    case "workspace-whiteboard--keep-private-copy":
      await expect(page.getByText("Private on this device.")).toBeVisible();
      return expect(alert).toHaveCount(0);
    case "workspace-whiteboard--save-failed":
      return expect(button("Try again")).toBeEnabled();
    case "workspace-whiteboard--shared-storage-full":
      await expect(alert).toContainText("storage is full or blocked");
      return expect(button("Save changes")).toBeEnabled();
    case "workspace-whiteboard--unsaved-while-offline":
      await expect(alert).toContainText("The board owner is offline");
      return expect(button("Keep in private sketch")).toBeEnabled();
    case "workspace-whiteboard--other-window-unsaved":
      await expect(alert).toContainText("Another window has unsaved changes");
      return expect(button("Save changes")).toBeEnabled();
    case "workspace-navigation--whiteboard-request":
      return expect(
        page.getByRole("button", { name: /Whiteboard request · Studio/ }),
      ).toBeVisible();
    case "workspace-whiteboard--unsupported-shape":
      await expect(alert).toContainText(/The rectangle at 29\d, 0 has a link/);
      return expect(button("Remove what can’t be shared")).toBeEnabled();
    case "workspace-whiteboard--owner-away":
      return expect(page.getByText("Owner offline · View only")).toBeVisible();
    case "workspace-whiteboard--access-ended":
      return expect(button("Open shared board")).toBeEnabled();
    case "workspace-whiteboard--access-approved":
      return expect(page.getByText(/Access approved/)).toBeVisible();
    case "workspace-whiteboard--stop-sharing":
      return expect(page.getByLabel("Access for Route planner")).toHaveCount(0);
    case "workspace-whiteboard--saved-sketch":
    case "workspace-whiteboard--on-phone":
    case "workspace-whiteboard--clear-and-undo":
      return expect(button("Attach to message")).toBeEnabled();
    case "workspace-whiteboard--attach-snapshot":
      return expect(page.getByRole("dialog")).toHaveCount(0);
    case "workspace-whiteboard--attaching":
      return expect(button("Attaching…")).toBeDisabled();
    case "workspace-whiteboard--switch-host-while-attaching":
      return expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(
        "Pick the ripe apples",
      );
    case "workspace-whiteboard--attachment-rejected":
      return expect(alert).toContainText("Check the draft before retrying");
    case "workspace-whiteboard--picture-failed":
      return expect(alert).toContainText("Your sketch is unchanged.");
    case "workspace-whiteboard--changed-elsewhere":
      await expect(alert).toContainText("changed in another window");
      return expect(button("Keep this one")).toBeEnabled();
    case "workspace-whiteboard--picture-refused":
      return expect(alert).toContainText("holds shapes and text");
    case "workspace-whiteboard--message-full":
      return expect(alert).toContainText("no room for the picture");
    case "workspace-whiteboard--storage-full":
      return expect(alert).toContainText("Attach the sketch to keep a copy.");
    case "chat-message--copied":
      return expect(button("Copied")).toBeVisible();
    case "chat-message--copy-reset":
      return expect(button("Copy")).toBeEnabled();
    case "workspace-client--copy-failed":
      return expect(alert).toContainText("Clipboard unavailable.");
  }
}
