import { webLink } from "../platform/webLink";
import { clearPhoneDrafts, pendingDrafts } from "./drafts";
import type { WorkspaceCommand } from "@tuki/protocol";
import type { Native, Endpoint } from "../platform/view";
import { localCapabilities, type Platform, type Reply } from "../platform/platform";
import { agentCommands } from "../agents/installation";
import type { TerminalEvent } from "../platform/workspace";
import { createHost, hostKey, localHost, reportTo } from "../host/host";
import { reportHostWarning } from "../host/warnings";
import { webDictation } from "../chat/dictation";
import { savedSelection } from "./selection";
import { viewerConnection, type Phone, type Link } from "./connection";
import { desktopRecovery } from "./desktopRecovery";
import { reconcileViews } from "./reconcile";

export function clearSelection() {
  clearPhoneDrafts();
  savedSelection(localHost, "sessionStorage", null);
  // Restoring an active side chat also subscribes to it on the new connection.
  try {
    sessionStorage.removeItem(hostKey(localHost, "panelTabs"));
  } catch {
    // A blocked session store must not prevent pairing or revocation.
  }
}

export function platform(
  endpoint: () => Promise<Endpoint>,
  native?: Native,
  phone?: Phone,
  // Everything this connection receives belongs to one host.
  host = localHost,
  link?: Link,
): Platform {
  const report = (error: unknown) => reportTo(host, error);
  const limited = !!(phone || link);
  if (!limited) native?.onHostWarning?.((warning) => reportHostWarning(host, warning));
  const capabilities: Platform["capabilities"] = limited
    ? {}
    : native && !native.dictation
      ? { ...localCapabilities, dictation: undefined }
      : localCapabilities;
  const connection = viewerConnection({
    host,
    endpoint,
    desktop: !!native,
    capabilities,
    phone,
    link,
  });
  const { send } = connection;
  const linkedViewers = new Set<Platform["remote"]>();
  if (!host.id && !link) {
    host.openLink = (target, selected, ended) => {
      const { pairing } = connection;
      const child = createHost(target.id, () => api, pairing);
      const end = () => {
        linkedViewers.delete(api.remote);
        ended();
      };
      const api = platform(
        endpoint,
        undefined,
        phone && { cookie: phone.cookie, closed: end },
        child,
        {
          target: { ...target, pairing },
          name: () =>
            host.chats.getState().hosts?.linked.get(target.id)?.name ?? "the linked computer",
          selected,
          ended: end,
          signal: child.lifetime.signal,
        },
      );
      // The active host supplies the transcript. The device saves or shares it.
      api.exportThread = host.platform.exportThread;
      api.copyImage = host.platform.copyImage;
      api.saveFile = host.platform.saveFile;
      api.saveAttachment = host.platform.saveAttachment;
      linkedViewers.add(api.remote);
      return {
        host: child,
        ready: api.remote.start(),
        close() {
          linkedViewers.delete(api.remote);
          child.lifetime.abort();
        },
      };
    };
  }
  const terminals = new Map<string, (event: TerminalEvent) => void>();
  // Private to this window and host. A reload, another tab or a fresh
  // pairing never inherits the ability to reconnect to these processes.
  type Shell = { key: string; cols: number; rows: number; deadline?: number };
  const shells = new Map<string, Shell>();
  // Project commands and login terminals have no reconnect key. Their tabs can outlive the process.
  const sessionTerminals = new Set<string>();
  async function resumeShell(ws: WebSocket, id: string, shell: Shell) {
    // The replacement can reach the server before the old socket closes.
    // Only retry attachment, and only in the original recovery window.
    const current = () => connection.socket === ws && shells.get(id) === shell;
    for (let delay = 250; current(); delay = Math.min(4000, delay * 2)) {
      const { key, cols, rows } = shell;
      try {
        await send({ type: "terminal", command: { type: "resume", id, key, cols, rows } });
      } catch (error) {
        if (!current()) return;
        if (shell.deadline && Date.now() + delay < shell.deadline) {
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
        shells.delete(id);
        terminals.get(id)?.({ exitCode: -1, error: String(error) });
        return;
      }
      if (current()) {
        delete shell.deadline;
        terminals.get(id)?.({ queued: false });
      }
      return;
    }
  }
  let draftWarning: { threadId: string; message: string } | undefined;
  const sending = new Set<string>();
  const edits = pendingDrafts(
    send,
    (id) => connection.ready && !host.chats.getState().hiddenThreadIds?.has(id),
    (failed) => {
      const warning = "Keep this tab open. Your device could not save unsynced text.";
      if (failed) report(warning);
      else if (host.chats.getState().error === warning) report(undefined);
    },
    (threadId, message) => {
      if (message) {
        draftWarning = { threadId, message };
        report(message);
      } else if (draftWarning?.threadId === threadId) {
        if (host.chats.getState().error === draftWarning.message) report(undefined);
        draftWarning = undefined;
      }
    },
    (id) => host.chats.getState().threads[id],
    (id) => sending.has(id),
    (id, current, recoveredDrafts) =>
      host.chats.setState((state) => ({
        threads: { ...state.threads, [id]: current },
        recoveredDrafts,
      })),
    native && !limited ? (id) => host.chats.getState().threads[id]?.draft : undefined,
  );
  const {
    drafts,
    saving,
    savedRevisions,
    keepCopy,
    recovered,
    dismissRecovered,
    markSubmitted,
    flush,
    setDraft,
  } = edits;
  const apply = reconcileViews(host, edits, {
    native,
    phone: !!phone,
    limited,
    canNotify: () => host === localHost,
  });
  async function syncDraft(threadId: string) {
    const edit = drafts.get(threadId);
    if (!edit) return;
    // A lost reply could replay this edit over a later append or replacement.
    // Wait for it before applying the reviewed change.
    const original = connection.socket;
    flush();
    const active = saving.get(threadId);
    await active?.saving;
    if (active !== edit && connection.socket === original) await edit.saving;
    if (connection.socket !== original || !edit.confirmed || drafts.has(threadId))
      throw new Error("Check your draft and try again.");
  }
  function request<C extends WorkspaceCommand>(command: C): Promise<Reply<C>> {
    if (
      connection.ready &&
      command.type === "thread" &&
      command.action.type === "submit" &&
      command.action.draftGeneration !== undefined &&
      drafts.get(command.threadId)?.draft.trim() === command.action.text.trim()
    )
      markSubmitted(command.threadId, command.action.draftGeneration);
    // A command that consumes the displayed text cannot overtake a coalesced edit.
    if (
      command.type === "thread" &&
      (command.action.type === "returnToParent" || command.action.type === "discardDraft") &&
      drafts.has(command.threadId)
    ) {
      const { action } = command;
      const id = command.threadId;
      return syncDraft(id).then(() => {
        // Only our acknowledged save may advance the reviewed revision.
        const draftRevision = savedRevisions.get(id);
        if (draftRevision === undefined || drafts.has(id))
          throw new Error("Check your draft and try again.");
        return send({ ...command, action: { ...action, draftRevision } });
      });
    }
    if (command.type === "prepareDraftWorktree" && drafts.has(command.threadId)) {
      const id = command.threadId;
      return syncDraft(id).then(() => {
        const draftRevision = savedRevisions.get(id);
        if (draftRevision === undefined || drafts.has(id) || command.review)
          throw new Error("Check your draft and try again.");
        return send({ ...command, draftRevision });
      });
    }
    const dependency =
      command.type === "newSideChat" && command.command != null
        ? command.parentId
        : command.type === "thread" &&
            (command.action.type === "stashPrompt" ||
              command.action.type === "restoreStashedPrompt" ||
              command.action.type === "appendDiffComments" ||
              (command.action.type === "attachImages" && command.action.insertion))
          ? command.threadId
          : undefined;
    if (dependency && drafts.has(dependency))
      return syncDraft(dependency).then(() => send(command));
    if (command.type === "watchThread") connection.watching = command;
    if (
      [
        "thread",
        "newThread",
        "openHomeDraft",
        "draftIssue",
        "continueThread",
        "newScratch",
        "createProject",
        "promoteScratch",
        "linkFolder",
        "addRoot",
        "removeProject",
        "newSideChat",
        "discardUnusedSideChat",
        "createWorktree",
        "runRemote",
        "openWorktree",
      ].includes(command.type)
    )
      flush();
    if (
      command.type === "thread" &&
      (command.action.type === "appendPlanComments" ||
        command.action.type === "appendBrowserFeedback") &&
      drafts.has(command.threadId)
    )
      return Promise.reject(new Error("Check your draft before adding comments."));
    if (connection.ready && command.type === "thread" && command.action.type === "submit") {
      const id = command.threadId;
      const edit = drafts.get(id);
      const active = saving.get(id);
      if (edit && !active) return Promise.reject(new Error("Check your draft before sending."));
      const current = host.chats.getState().threads[id];
      const ownSave =
        current?.draftRevision !== undefined && savedRevisions.get(id) === current.draftRevision;
      const attempted = edit?.draft ?? (ownSave ? current?.draft : undefined);
      const sentText = command.action.text;
      const beforeSteer = command.action.steerTurn && host.chats.getState().chats[id]?.queue;
      function keepAttempt() {
        const state = host.chats.getState();
        const latest = state.threads[id];
        // A refusal can follow a committed transfer from draft to queue.
        // Recover only text that isn't already held for this viewer to review.
        if (
          beforeSteer &&
          latest?.draftGeneration !== current?.draftGeneration &&
          state.chats[id]?.queue.some(
            (item) =>
              item.revision &&
              item.text === sentText &&
              !beforeSteer.some((previous) => previous.id === item.id),
          )
        )
          return;
        if (
          (edit || (drafts.has(id) && latest?.draftGeneration === current?.draftGeneration)) &&
          attempted &&
          attempted.trim() === sentText.trim() &&
          !host.lifetime.signal.aborted &&
          latest?.draft !== attempted
        )
          host.chats.setState({ recoveredDrafts: keepCopy(id, attempted) });
      }
      if (active && active !== edit) {
        const original = connection.socket;
        return active.saving!.then(() => {
          if (connection.socket !== original || !edit || drafts.get(id) !== edit) {
            keepAttempt();
            throw new Error("Message not sent. Check your draft before sending.");
          }
          return request(command);
        });
      }
      sending.add(id);
      return send(
        edit ? { ...command, action: { ...command.action, afterDraft: edit.revision } } : command,
      )
        .catch((error) => {
          keepAttempt();
          throw error;
        })
        .finally(() => {
          sending.delete(id);
          if (drafts.has(id)) flush();
        });
    }
    const terminal =
      command.type === "projectActions" && command.operation.type === "run"
        ? command.operation.terminalId
        : command.type === "terminal" && command.command.type === "open" && command.command.login
          ? command.command.id
          : undefined;
    if (native?.updates && terminal && !sessionTerminals.has(terminal)) {
      sessionTerminals.add(terminal);
      return send(command).catch((error) => {
        sessionTerminals.delete(terminal);
        throw error;
      });
    }
    return send(command);
  }
  const canReload = () =>
    !recovered().length &&
    !drafts.size &&
    !sending.size &&
    Array.from(linkedViewers).every((viewer) => viewer.canReload?.() !== false);
  return {
    capabilities,
    settingsDialog: !!native && !phone,
    zoom: native?.zoom,
    panelStorage: limited ? undefined : native ? "local" : "session",
    phone: !!phone,
    openExternal: link
      ? undefined
      : (native?.openExternal ??
        (async (url) => {
          const safe = webLink(url);
          if (safe) window.open(safe, "_blank", "noopener,noreferrer");
        })),
    webhookOrigin:
      native && !limited
        ? async () => {
            const { url } = await endpoint();
            return "http://" + new URL(url).host;
          }
        : undefined,
    managePhones: native ? (action) => request({ type: "phones", ...action }) : undefined,
    board: link ? undefined : (threadId, action) => request({ type: "board", threadId, action }),
    manageHosts: native && !phone ? (action) => request({ type: "hosts", ...action }) : undefined,
    notifications: native?.notifications,
    ...desktopRecovery(
      { updates: limited ? undefined : native?.updates, backups: native?.backups },
      {
        host,
        edits,
        connection,
        canReload,
        hasTerminals: () => !!(shells.size || sessionTerminals.size),
      },
    ),
    dictation: limited ? undefined : native ? native.dictation : webDictation(),
    async promptOrigin() {
      if (!native) return location.origin;
      const { browserOrigin } = await endpoint();
      if (!browserOrigin) throw new Error("Start the Tuki web host before creating a prompt link.");
      return browserOrigin;
    },
    remote: {
      canReload,
      // A suspended WebView can retain an apparently open socket for minutes.
      // A new view refreshes grants and selection and only retries draft edits.
      resume: limited
        ? () => {
            connection.resume();
            for (const viewer of linkedViewers) viewer.resume?.();
          }
        : undefined,
      request,
      dismissRecovered(copyId) {
        host.chats.setState({ recoveredDrafts: dismissRecovered(copyId) });
      },
      setDraft,
      syncDraft,
      start: () =>
        connection.start({
          edits,
          apply,
          resumeShells(ws) {
            for (const [id, shell] of shells) void resumeShell(ws, id, shell);
          },
          terminal(id, event) {
            if ("exitCode" in event) {
              shells.delete(id);
              sessionTerminals.delete(id);
            }
            terminals.get(id)?.(event);
          },
          disconnectTerminals(err, ended) {
            sessionTerminals.clear();
            if (ended) shells.clear();
            for (const [id, receive] of terminals) {
              const shell = shells.get(id);
              if (shell) {
                shell.deadline ??= Date.now() + 30000;
                receive({ queued: true });
              } else {
                receive({ exitCode: -1, error: err.message });
                terminals.delete(id);
              }
            }
          },
        }),
    },
    projects: () => request({ type: "projects" }),
    chooseFolder: native?.chooseFolder,
    agents: agentCommands(host, request, native),
    async release(id) {
      await request({ type: "release", id }).catch(() => undefined);
    },
    browser: { ...native?.browser, endpoint: () => request({ type: "browser" }) },
    workspace: {
      query: (root, query, target) => request({ type: "query", root, query, target }),
      async git(root, action, target) {
        await request({ type: "git", root, action, target });
      },
      terminal: (cmd) => {
        if (cmd.type === "close") {
          shells.delete(cmd.id);
          sessionTerminals.delete(cmd.id);
        }
        const shell = shells.get(cmd.id);
        if (cmd.type === "resize" && shell) {
          shell.cols = cmd.cols;
          shell.rows = cmd.rows;
          if (!connection.ready) return;
        }
        const receiver = terminals.get(cmd.id);
        void request({ type: "terminal", command: cmd }).then(
          (key) => {
            if (
              cmd.type === "open" &&
              !cmd.login &&
              typeof key === "string" &&
              receiver &&
              terminals.get(cmd.id) === receiver
            ) {
              shells.set(cmd.id, { key, cols: cmd.cols, rows: cmd.rows });
            }
          },
          (e) => {
            host.report(e);
            if (cmd.type === "open") terminals.get(cmd.id)?.({ exitCode: -1, error: String(e) });
          },
        );
      },
      onTerminal(id, receive) {
        terminals.set(id, receive);
        return () => {
          shells.delete(id);
          terminals.delete(id);
        };
      },
    },
    visual: native?.visual ?? ((html) => request({ type: "visual", html })),
    releaseVisual:
      native?.releaseVisual ??
      (async (url) => {
        await request({ type: "releaseVisual", url }).catch(() => {});
      }),
    copyImage: native?.copyImage,
    saveFile: native?.saveFile,
    localFiles: limited ? undefined : native?.localFiles,
    saveAttachment: native?.saveAttachment,
    exportThread:
      native?.exportThread ??
      (async (content) => {
        const a = document.createElement("a");
        a.download = "conversation.md";
        a.href = URL.createObjectURL(new Blob([content], { type: "text/markdown" }));
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }),
  };
}
