import { accepts, localOptions } from "../preferences/notificationOptions";
import type { ThreadAlert, Workflow } from "@tuki/protocol";
import { isWaiting, waitingWorkflows } from "../model/attention";
import type { Thread } from "../model/model";
import type { Platform } from "../platform/platform";

export const alertKey = "tuki.notifications";
export function alertMode() {
  try {
    return window.localStorage?.getItem(alertKey) ?? "off";
  } catch {
    return "off";
  }
}

export const previewKey = "tuki.notificationPreview";
export function previewMode() {
  try {
    const mode = window.localStorage?.getItem(previewKey);
    return mode === "project" || mode === "thread" ? mode : "private";
  } catch {
    return "private";
  }
}

function notificationContext(workspace: string, title: string, label?: (path: string) => string) {
  const mode = previewMode();
  if (mode === "private") return undefined;
  const project = label?.(workspace) ?? workspace.split(/[\\/]/).filter(Boolean).at(-1);
  return (
    [project, mode === "thread" && title]
      .filter(Boolean)
      .join(" · ")
      .replace(/[\r\n\t]+/g, " ")
      .slice(0, 160) || undefined
  );
}

function threadAlert(previous: Thread | undefined, next: Thread, mode: string, visible: boolean) {
  if (
    visible ||
    next.transient ||
    next.archived ||
    (next.sideChat && !localOptions(mode, previewMode()).sideChats) ||
    (mode !== "all" && mode !== "attention")
  )
    return;
  if (next.waiting) return previous?.waiting ? undefined : "attention";
  if (
    mode === "all" &&
    !next.quietCompletion &&
    next.completedTurn &&
    next.completedTurn !== previous?.completedTurn &&
    next.organization?.type !== "snoozed"
  )
    return "completed";
}

export function notifyWorkflows(
  native: Platform["notifications"],
  previous: Workflow[],
  next: Workflow[],
  label?: (path: string) => string,
) {
  if (!native || !["attention", "all"].includes(alertMode())) return;
  const options = localOptions(alertMode(), previewMode());
  if (!options.approvals) return;
  for (const { gate, workspace, title } of waitingWorkflows(next)) {
    if (isWaiting(previous, gate)) continue;
    void native
      .show(gate, "workflow", notificationContext(workspace, title, label), !options.sound)
      .catch(() => {
        /* The window may already be closed. */
      });
  }
}

export function notifyThread(
  native: Platform["notifications"],
  previous: Thread | undefined,
  next: Thread,
  selected: string,
  label?: (path: string) => string,
) {
  const mode = alertMode();
  if (mode === "off") return;
  const kind = threadAlert(
    previous,
    next,
    mode,
    next.id === selected &&
      document.hasFocus() &&
      !document.hidden &&
      !!document.querySelector('.center[data-host=""] .composer')?.checkVisibility(),
  );
  if (!kind) return;
  const options = localOptions(mode, previewMode());
  if (kind === "completed" ? !options.finished : !options.approvals && !options.questions) return;
  show(native, next, kind, !options.sound, label);
}

export async function notifyEvent(
  platform: Platform,
  event: ThreadAlert,
  next: Thread,
  label: (path: string) => string,
) {
  const native = platform.notifications;
  const mode = alertMode();
  if (!["all", "attention"].includes(mode) || next.archived || next.transient) return;
  if (!native && (typeof Notification === "undefined" || Notification.permission !== "granted"))
    return;
  if (!accepts(localOptions(mode, previewMode()), event.kind, next.sideChat)) return;
  // Local browser windows and Electron share one claim on the host. Never retry
  // a lost reply: a different viewer may already have displayed this event.
  if (!(await platform.remote.request({ type: "claimAlert", id: event.id }))) return;
  const current = alertMode();
  const options = localOptions(current, previewMode());
  if (current === "off" || !accepts(options, event.kind, next.sideChat)) return;
  show(native, next, event.kind, !options.sound, label);
}

function show(
  native: Platform["notifications"],
  next: Thread,
  kind: ThreadAlert["kind"] | "attention",
  silent: boolean,
  label?: (path: string) => string,
) {
  const context = notificationContext(next.workspace, next.title, label);
  if (native) {
    void native.show(next.id, kind, context, silent).catch(() => {
      /* The window may already be closed. */
    });
    return;
  }
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const alert = new Notification(context ?? "Tuki", {
      body: {
        attention: "A thread needs your attention.",
        approval: "Approval needed.",
        question: "A question needs your answer.",
        completed: "A turn finished.",
        failure: "A turn failed.",
      }[kind],
      silent,
      tag: "tuki-" + next.id,
    });
    alert.onclick = () => {
      alert.close();
      window.focus();
      window.dispatchEvent(new CustomEvent("tuki:notification", { detail: next.id }));
    };
  } catch {
    /* Some browsers only support service worker notifications. */
  }
}
