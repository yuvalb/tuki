import { delegationNotice, type Entry, type Thread } from "../model/model";
import { exportMarkdown } from "./history";
import type { Conversation } from "../model/state";
import type { Provider } from "../platform/session";
import type {
  MessageMatch,
  DraftFile,
  DraftInsertion,
  PromptImage,
  ThreadAction,
} from "@tuki/protocol";
import { moveFile } from "./promptText";
import {
  requestThread,
  hasWorkspaceCode,
  perHost,
  reportTo,
  useHost,
  type Host,
} from "../host/host";
export { useChats } from "./state";
export { anchorFor, busy, type Conversation } from "../model/state";
export const setupTarget = (thread: Thread) => ({
  provider: thread.provider,
  workspace: thread.workspace,
  revision: thread.setupRevision,
});
type ListedSession = { listingId: string; sessionId: string };

function selectionReady(host: Host, thread: string, signal: AbortSignal) {
  const previous = host.chats.getState().selected;
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      const state = host.chats.getState();
      // A subsequent operation such as New thread can replace the requested
      // selection in a single update. Never wait for an intermediate view.
      if (
        !signal.aborted &&
        !state.disconnected &&
        state.selected === previous &&
        previous !== thread &&
        state.threads[thread]
      )
        return;
      stop();
      signal.removeEventListener("abort", check);
      if (!signal.aborted && (state.disconnected || !state.threads[thread]))
        reject(new Error("Thread unavailable"));
      else resolve();
    };
    const stop = host.chats.subscribe(check);
    signal.addEventListener("abort", check);
    check();
  });
}

/** Everything a viewer can do with the conversations of one host. */
export const chatActions = perHost((host: Host) => {
  const { report } = host;
  let waiting: AbortController | undefined;
  type Navigation = (threadId?: string, created?: Promise<string>) => void;
  const navigation = new Set<Navigation>();
  function onNavigate(listener: Navigation) {
    navigation.add(listener);
    return () => {
      navigation.delete(listener);
    };
  }
  function navigating(threadId?: string, created?: Promise<string>) {
    waiting?.abort();
    cancelHistoryAction();
    for (const listener of navigation) listener(threadId, created);
  }
  type HistoryAction = (chat: Conversation) => void;
  const history = new Map<string, { request: Promise<void>; action?: HistoryAction }>();
  function publishHistoryLoads() {
    host.chats.setState({ loadingHistory: new Set(history.keys()) });
  }

  // Leaving the menu cancels the action, but the server may already have
  // advanced the page. Keep the offset reserved until its view catches up.
  function cancelHistoryAction() {
    for (const load of history.values()) load.action = undefined;
  }
  function loadHistory(threadId: string, before: number, action?: HistoryAction) {
    const pending = history.get(threadId);
    if (pending) return pending.request;
    const { selected } = host.chats.getState();
    const all = !!action;
    let acknowledged = false;
    const request = host.platform.remote
      .request({ type: "loadHistory", threadId, before, all })
      .then(
        () => {
          acknowledged = true;
          check();
        },
        (error) => {
          if (history.get(threadId) !== load) return;
          finish();
          throw error;
        },
      );
    const load = { request, action };
    if (all)
      void request.catch((error) => {
        if (load.action) report(error);
      });
    history.set(threadId, load);
    const stop = host.chats.subscribe(check);
    publishHistoryLoads();
    return request;

    function finish() {
      stop();
      history.delete(threadId);
      publishHistoryLoads();
    }
    // Watch from dispatch. A viewer can leave and return before the reply.
    function check() {
      if (history.get(threadId) !== load) return;
      const state = host.chats.getState();
      const chat = state.chats[threadId];
      if (state.disconnected || state.selected !== selected || !chat) {
        finish();
      } else if (!all && chat.historyStart !== before) {
        // Timeline can request the next page as soon as the offset advances.
        finish();
      } else if (all && acknowledged && !chat.historyStart && !chat.historyLater) {
        finish();
        load.action?.(chat);
      }
    }
  }
  function withHistory(threadId: string, run: HistoryAction) {
    const { chats, disconnected } = host.chats.getState();
    const current = chats[threadId];
    if (!current || history.has(threadId)) return;
    if (!current.historyStart && !current.historyLater) return run(current);
    if (!disconnected) void loadHistory(threadId, current.historyStart ?? 0, run);
  }
  function dismissExportError(threadId: string) {
    const exportErrors = new Map(host.chats.getState().exportErrors);
    exportErrors.delete(threadId);
    host.chats.setState({ exportErrors });
  }
  async function saveMarkdown(thread: Thread, entries: Entry[]) {
    const threadId = thread.id;
    const previous = host.chats.getState().exportErrors?.get(threadId);
    const result = await exportMarkdown(host, thread, entries).catch(() => "failed");
    const { exportErrors } = host.chats.getState();
    if (result === "failed") {
      host.chats.setState({ exportErrors: new Map(exportErrors).set(threadId, Symbol()) });
    } else if (result === "saved" && previous && exportErrors?.get(threadId) === previous) {
      dismissExportError(threadId);
    }
  }
  async function addProject(root: string) {
    navigating();
    await host.platform.remote.request({ type: "addRoot", root });
  }
  // The web dialog owns its validation errors. A native picker reports to this host.
  async function chooseProject(choose: () => Promise<string | undefined>) {
    const previous = host.chats.getState().errorSource;
    try {
      const root = await choose();
      if (!root) return;
      await addProject(root);
      if (previous?.type === "folder" && host.chats.getState().errorSource === previous)
        reportTo(host);
    } catch (error) {
      report(error, { type: "folder" });
    }
  }
  function requestAction(target: string | Thread, action: ThreadAction) {
    if (typeof target !== "string") return requestThread(host, target, action);
    const handoffPosition = host.chats.getState().threads[target]?.handoffPosition;
    return requestThread(host, { id: target, handoffPosition }, action);
  }
  function reportAction(error: unknown) {
    // A direct model selection can race the send. The thread's pendingModel
    // already owns this notice and clears it when the agent replies.
    if (hasWorkspaceCode(error, "modelPending")) return;
    report(error);
  }
  function action(target: string | Thread, command: ThreadAction) {
    if (
      command.type === "forkThread" ||
      command.type === "forkFromHere" ||
      command.type === "importSession"
    )
      navigating();
    return requestAction(target, command).catch(reportAction);
  }
  // Pending reads follow edits in this viewer only. A replacement by another
  // viewer must fail the original draft check when the file finishes reading.
  const pendingPastes = new Set<{ id: string; insertion: DraftInsertion }>();
  function pendingPaste({ id, draft }: Thread, at: number, before?: string) {
    const paste = { id, insertion: { draft, at, before } };
    pendingPastes.add(paste);
    return { insertion: paste.insertion, release: () => pendingPastes.delete(paste) };
  }

  function setDraft(
    id: string,
    draft: string,
    files?: DraftFile[],
    edit?: { caret: number; start?: number },
  ) {
    const { threads, chats } = host.chats.getState();
    const thread = threads[id];
    if (!thread || (thread.draft === draft && !files)) return;
    const draftFiles =
      files ??
      thread.draftFiles?.map(({ id, at }) => ({
        id,
        at: moveFile(thread.draft, draft, at),
      }));
    for (const paste of pendingPastes) {
      const { insertion } = paste;
      if (paste.id !== id || thread.draft !== insertion.draft) continue;
      insertion.at = moveFile(thread.draft, draft, insertion.at, edit);
      insertion.draft = draft;
      if (!draftFiles?.some((file) => file.id === insertion.before && file.at === insertion.at))
        insertion.before = undefined;
    }
    const chat = chats[id];
    // Capture the previous text for crash recovery before publishing this edit.
    if (draftFiles?.length) host.platform.remote.setDraft(id, draft, draftFiles);
    else host.platform.remote.setDraft(id, draft);
    host.chats.setState({
      threads: { ...threads, [id]: { ...thread, draft, draftFiles } },
      chats: chat?.suggestedDraftId
        ? { ...chats, [id]: { ...chat, suggestedDraftId: undefined } }
        : chats,
    });
  }
  async function undoable(
    target: Thread | string,
    action:
      | Extract<ThreadAction, { type: "setOrganization" | "pin" | "setArchived" }>
      | Omit<Extract<ThreadAction, { type: "discardDraft" }>, "undoId">,
    message: string,
  ) {
    const thread = typeof target === "string" ? host.chats.getState().threads[target] : target;
    if (!thread) throw new Error("This thread is no longer available.");
    const id = crypto.randomUUID();
    await requestAction(thread, { ...action, undoId: id });
    host.chats.setState({ threadUndo: { id, threadId: thread.id, title: thread.title, message } });
  }
  async function finishUndo(restore: boolean) {
    const undo = host.chats.getState().threadUndo;
    if (!undo) return;
    host.chats.setState({ threadUndo: undefined });
    try {
      await requestAction(undo.threadId, {
        type: restore ? "undoThreadAction" : "forgetThreadAction",
        undoId: undo.id,
      });
    } catch (error) {
      if (restore) report(error);
    }
  }
  const setOrganization = (thread: Thread, state: import("@tuki/protocol").ThreadOrganization) => {
    const action = {
      type: "setOrganization",
      state,
      revision: thread.organizationRevision ?? "",
    } as const;
    return state.type === "snoozed"
      ? undoable(thread, action, "Snoozed")
      : requestAction(thread, action);
  };
  const setPinned = (id: string, pinned: boolean) =>
    undoable(id, { type: "pin", pinned }, pinned ? "Pinned" : "Unpinned").catch(report);
  const setSetup = (thread: Thread, setup: Thread["setup"]) =>
    requestAction(
      thread,
      setup
        ? { type: "setSetup", target: setupTarget(thread), setup }
        : { type: "clearSetup", target: setupTarget(thread) },
    );
  function newActiveThread() {
    const { selected, threads, projectFolders } = host.chats.getState();
    const root = threads[selected]?.workspace;
    if (root && projectFolders?.some((folder) => folder.root === root && folder.kind !== "scratch"))
      newThread(root);
    else newScratch();
  }
  function newScratch(provider: string | null = null) {
    void draftThread(undefined, "", provider).catch(report);
  }
  function newThread(
    workspace: string,
    provider: string | null = null,
    draft = "",
    parentId?: string,
  ) {
    void draftThread(workspace, draft, provider, parentId).catch(report);
  }
  // The prompt opens as a draft. Only Send in the new conversation starts an agent.
  function draftThread(
    root: string | undefined,
    draft: string,
    provider: string | null = null,
    parentId: string | null = null,
  ) {
    const created = host.platform.remote.request(
      root === undefined
        ? { type: "newScratch", provider, draft }
        : { type: "newThread", root, provider, draft, parentId },
    );
    navigating(undefined, created);
    return created;
  }
  function openHomeDraft(root: string | null, draft: string, requestId: string) {
    const created = host.platform.remote.request({ type: "openHomeDraft", root, draft, requestId });
    navigating(undefined, created);
    return created;
  }
  function draftIssue(draft: import("@tuki/protocol").GithubIssueDraft) {
    const created = host.platform.remote.request({ type: "draftIssue", draft });
    navigating(undefined, created);
    return created;
  }
  function continueThread(parent: Thread, provider = parent.provider) {
    navigating();
    void host.platform.remote
      .request({
        type: "continueThread",
        parentId: parent.id,
        provider,
        handoffPosition: parent.handoffPosition,
      })
      .catch(report);
  }
  function newSideChat(
    parentId: string,
    handoffPosition: number | undefined,
    draft: string,
    command: string | null,
  ) {
    return host.platform.remote.request({
      type: "newSideChat",
      parentId,
      handoffPosition,
      draft,
      command,
    });
  }
  function watchThread(threadId: string | null, otherThreadId?: string) {
    return host.platform.remote
      .request({ type: "watchThread", threadId, ...(otherThreadId && { otherThreadId }) })
      .catch(report);
  }
  function discardUnusedSideChat(threadId: string) {
    return host.platform.remote.request({ type: "discardUnusedSideChat", threadId }).catch(report);
  }
  function subthread(parent: Thread, draft = "") {
    newThread(parent.workspace, parent.provider, draft, parent.id);
  }
  function forkThread(parent: Thread, cursorId?: string) {
    void action(parent, { type: "forkThread", cursorId: cursorId ?? null });
  }
  // The sidebar, search and host switcher share one viewer. An acknowledgement
  // alone cannot tell another caller whether its cached selection is current.
  let pendingSelection: Promise<void> | undefined;
  const canSwitchHosts = () => !!(host.id || host.chats.getState().hosts?.linked.size);
  function requestSelection(id: string, onSelected?: () => void, match?: MessageMatch) {
    // Send in click order. Queueing behind a snapshot can put an old click
    // after a later New thread command. Only the latest wait is still useful.
    navigating(id);
    const request = requestAction(
      id,
      match
        ? {
            type: "selectMessage",
            position: match.position,
            excerpt: match.excerpt,
            archived: !!host.chats.getState().threads[id]?.archived,
          }
        : { type: "selectThread" },
    );
    // Even a local sidebar click can be acknowledged before a menu on the
    // previous row opens. Keep it pending until the viewer catches up.
    const controller = new AbortController();
    waiting = controller;
    const selection = request
      .then(async () => {
        if (controller.signal.aborted) return;
        await selectionReady(host, id, controller.signal);
        if (!controller.signal.aborted && host.chats.getState().selected === id) onSelected?.();
      })
      .finally(() => {
        if (pendingSelection === selection) {
          pendingSelection = undefined;
          waiting = undefined;
        }
      });
    pendingSelection = selection;
    return selection;
  }
  const selectThread = (id: string, onSelected?: () => void) =>
    requestSelection(id, onSelected).catch(report);

  // On a switchable viewer the cached thread can lag behind a previous tap.
  function revealThread(id: string) {
    const { selected, threads } = host.chats.getState();
    if (canSwitchHosts() || selected !== id || threads[id]?.unread) void selectThread(id);
  }

  function selectMessage(
    match: MessageMatch,
    jump: (target: { threadId: string; position: number }) => void,
  ) {
    const { threadId, position, excerpt } = match;
    function showMatch() {
      // A rewind can reuse a position. Never jump to a replacement tool or unrelated text.
      const entry = host.chats
        .getState()
        .chats[threadId]?.entries.find((item) => item.position === position);
      if (
        !entry ||
        (entry.type !== "user" && entry.type !== "agent") ||
        delegationNotice(entry) ||
        !entry.text.includes(excerpt)
      ) {
        report("This message changed. Search again.");
        return;
      }
      jump({ threadId, position });
    }
    return requestSelection(threadId, showMatch, match).catch(report);
  }

  const restoreThread = (id: string | Thread, onError = reportAction) =>
    requestAction(id, { type: "setArchived", archived: false }).catch(onError);
  const removeThread = (thread: Thread, archive: boolean, review: string) =>
    archive
      ? undoable(thread, { type: "setArchived", archived: true, review }, "Archived")
      : requestAction(thread, { type: "deleteThread", review });
  function returnToParent(parent: Thread, child: Thread, mentionAt?: number) {
    if (!child.answerRevision || parent.draftRevision === undefined) {
      report(new Error("Refresh the conversation before adding the answer."));
      return;
    }
    navigating();
    const previous = host.chats.getState().errorSource;
    return requestAction(parent, {
      type: "returnToParent",
      childId: child.id,
      answerRevision: child.answerRevision,
      draftRevision: parent.draftRevision,
      reviewed: {
        draft: parent.draft,
        files: parent.draftFiles ?? [],
        attachmentIds: parent.draftAttachmentIds ?? [],
        provider: parent.provider,
      },
      mentionAt,
    }).then(
      () => {
        if (
          previous?.type === "answer" &&
          previous.parentId === parent.id &&
          previous.childId === child.id &&
          host.chats.getState().errorSource === previous
        )
          reportTo(host);
      },
      (error) => report(error, { type: "answer", parentId: parent.id, childId: child.id }),
    );
  }
  function messageLinks(id: string, text: string, offsets: number[] = []) {
    const thread = host.chats.getState().threads[id];
    if (!thread) return [];
    const links: string[] = [];
    let offset = 0;
    for (const end of [...offsets, text.length]) {
      const segment = text.slice(offset, end);
      for (const match of segment.matchAll(/(?:^|\s)@("(?:[^"\\]|\\.)*")/g)) {
        try {
          const start = offset + match.index + match[0].indexOf("@");
          if (
            text
              .slice(text.lastIndexOf("\n", start) + 1, start)
              .trimStart()
              .startsWith(">")
          )
            continue;
          const path: string = JSON.parse(match[1]!);
          if (path.split(/[\\/]/).some((p) => p === ".." || p.includes(":"))) continue;
          const url = new URL("file:///");
          url.pathname = (thread.workspace + "/" + path)
            .replaceAll("\\", "/")
            .replaceAll("%", "%25");
          links.push(url.href);
        } catch {
          /* Leave incomplete references as ordinary prompt text. */
        }
      }
      offset = end;
    }
    return links;
  }
  function submit(
    thread: Thread,
    text: string,
    {
      attachmentIds = [],
      suggestedDraftId,
      steerTurn,
      emptyDraft,
      shown = host.chats.getState().chats[thread.id],
      onModelBlocked,
    }: {
      attachmentIds?: string[];
      suggestedDraftId?: string;
      steerTurn?: string;
      emptyDraft?: true;
      shown?: Conversation;
      onModelBlocked?: (reason: string) => void;
    } = {},
  ) {
    return requestAction(thread, {
      type: "submit",
      steerTurn,
      draftGeneration: thread.draftGeneration,
      emptyDraft,
      expectedProvider: thread.provider,
      expectedModel: shown?.options?.find((option) => option.id === "model")?.value,
      nextModel: shown?.nextModel,
      text,
      suggestedDraftId,
      draftFiles: thread.draftFiles,
      links: messageLinks(
        thread.id,
        text,
        thread.draftFiles?.map((file) => file.at),
      ),
      attachmentIds,
    }).then(
      () => true,
      (error: unknown) => {
        if (onModelBlocked && hasWorkspaceCode(error, "modelPending"))
          onModelBlocked("Message not sent. Check the model before sending.");
        else if (
          onModelBlocked &&
          error instanceof Error &&
          (hasWorkspaceCode(error, "modelChanged") ||
            hasWorkspaceCode(error, "modelRequired") ||
            hasWorkspaceCode(error, "nextModelChanged"))
        )
          onModelBlocked(error.message);
        else reportAction(error);
        return false;
      },
    );
  }
  const chooseSuggestion = (thread: Thread, id: string) =>
    action(thread, { type: "useSuggestion", id });
  const attachImages = (thread: Thread, images: PromptImage[], insertion?: DraftInsertion) =>
    requestAction(thread, {
      type: "attachImages",
      expectedProvider: thread.provider,
      images,
      insertion,
    }).then(
      () => true,
      (error: unknown) => {
        report(error);
        return false;
      },
    );
  const removeImage = (threadId: string, id: string) =>
    action(threadId, { type: "removeImage", id });
  const rewindThread = (thread: Thread, cursorId: string) =>
    action(thread, { type: "rewindThread", cursorId });
  const listSessions = (threadId: string, cursor: string | null = null, listingId?: string) =>
    action(threadId, { type: "listSessions", cursor, listingId });
  const importSession = (thread: Thread, target: ListedSession) =>
    action(thread, { type: "importSession", ...target });
  const archiveSession = (thread: Thread, target: ListedSession, archived: boolean) =>
    action(thread, { type: "archiveSession", ...target, archived });
  const inspectSession = (thread: Thread, target: ListedSession) =>
    action(thread, { type: "inspectSession", ...target });
  const deleteSession = (thread: Thread, target: ListedSession) =>
    action(thread, { type: "deleteSession", ...target });
  const closeListing = (thread: Thread, listingId: string) =>
    action(thread, { type: "closeListing", listingId });
  const renameThread = (thread: Thread, newTitle: string) =>
    requestAction(thread, { type: "renameThread", expectedTitle: thread.title, newTitle });
  const disconnect = (threadId: string) => action(threadId, { type: "disconnect" });
  const setBrowserAccess = (threadId: string, enabled: boolean) =>
    action(threadId, { type: "setBrowserAccess", enabled });
  function setWorkspaceTools(threadId: string, revision: string, enabled: boolean) {
    void host.platform.remote
      .request({ type: "setWorkspaceTools", threadId, revision, enabled })
      .catch(report);
  }
  const selectModel = (
    thread: Thread,
    provider: Provider,
    model: string | null,
    handoff: boolean,
  ) =>
    requestAction(thread, { type: "selectModel", from: thread.provider, provider, model, handoff });
  const setNextModel = (thread: Thread, model: string, effort?: string) =>
    requestAction(thread, {
      type: "setNextModel",
      provider: thread.provider,
      sessionId: thread.sessionId ?? "",
      selection: { model, effort },
    });
  const setOption = (threadId: string, configId: string, value: string) =>
    action(threadId, { type: "setOption", configId, value });
  const confirmApproval = (thread: Thread, value: string, revision: string) =>
    action(thread, { type: "confirmApproval", value, revision });
  const stopWork = (threadId: string, run: string) =>
    requestAction(threadId, { type: "stopWork", run });
  const answer = (
    threadId: string,
    requestId: string,
    answer: string,
    content: string | null = null,
  ) => requestAction(threadId, { type: "answer", requestId, action: answer, content });
  const respond = (threadId: string, requestId: string, optionId: string | null) =>
    requestAction(threadId, { type: "respond", requestId, optionId });
  const stop = (threadId: string) => action(threadId, { type: "stop" });
  const continueTask = (thread: Thread, taskId: string, message: string) =>
    action(thread, { type: "continueTask", provider: thread.provider, taskId, message });
  const resumeInterrupted = (threadId: string, resumeId: string) =>
    action(threadId, { type: "resumeInterrupted", resumeId });
  function resolveQuota(
    thread: Thread,
    type: "scheduleQuotaResume" | "cancelQuotaResume" | "resumeQuota" | "dismissQuota",
  ) {
    if (thread.quotaPause) return action(thread, { type, ticket: thread.quotaPause.id });
  }
  const retryPrompt = (threadId: string, ticket: string) =>
    action(threadId, { type: "retryPrompt", ticket });
  const dismissPrompt = (threadId: string, ticket: string) =>
    action(threadId, { type: "dismissPrompt", ticket });
  const resumeQueue = (thread: Thread, revision: string) =>
    action(thread, { type: "resumeQueue", revision });
  async function connect(threadId: string) {
    // Preparing a session also writes the thread. Let the first edit report
    // its own failure, and skip speculative startup for a superseded edit.
    try {
      await host.platform.remote.syncDraft(threadId);
    } catch {
      return;
    }
    const { chats, disconnected } = host.chats.getState();
    if (disconnected || !chats[threadId]) return;
    await requestAction(threadId, { type: "connect" }).catch((error) => {
      // Typing starts the agent. Its viewer may leave before the request arrives.
      if (host.chats.getState().chats[threadId]) report(error);
    });
  }
  function manageProviders(
    thread: Thread,
    operation: "list" | "set" | "disable",
    data: string | null = null,
    revision?: string,
  ) {
    if (!thread.sessionId) return;
    return action(thread, {
      type: "manageProviders",
      provider: thread.provider,
      sessionId: thread.sessionId,
      revision,
      action: operation,
      data,
    });
  }

  return {
    loadHistory,
    withHistory,
    cancelHistoryAction,
    saveMarkdown,
    dismissExportError,
    addProject,
    chooseProject,
    pendingPaste,
    setDraft,
    setOrganization,
    finishUndo,
    setUnread: (thread: Thread) =>
      requestAction(thread, {
        type: "setUnread",
        unread: !thread.unread,
        revision: thread.unreadRevision,
      }).catch(report),
    setNeverSettle: (thread: Thread) =>
      requestAction(thread, { type: "setNeverSettle", enabled: !thread.neverSettle }).catch(report),
    markAllRead: () => {
      const revisions: Record<string, string> = {};
      for (const t of Object.values(host.chats.getState().threads)) {
        if (t.unread && t.unreadRevision && !t.transient && !t.archived)
          revisions[t.id] = t.unreadRevision;
      }
      return host.platform.remote.request({ type: "markAllRead", revisions }).catch(report);
    },
    discardDraft: (thread: Thread) =>
      undoable(
        thread,
        {
          type: "discardDraft",
          draftRevision: thread.draftRevision!,
          reviewed: {
            draft: thread.draft,
            files: thread.draftFiles ?? [],
            attachmentIds: thread.draftAttachmentIds ?? [],
            provider: thread.provider,
          },
        },
        "Draft discarded",
      ),
    settleThread: (thread: Thread, review: string) =>
      undoable(
        thread,
        {
          type: "setOrganization",
          state: { type: "settled" },
          revision: thread.organizationRevision ?? "",
          review,
        },
        "Settled",
      ),
    setPinned,
    setSetup,
    newActiveThread,
    newScratch,
    newThread,
    openHomeDraft,
    draftIssue,
    continueThread,
    newSideChat,
    watchThread,
    discardUnusedSideChat,
    subthread,
    forkThread,
    get pendingSelection() {
      return pendingSelection;
    },
    onNavigate,
    revealThread,
    requestSelection,
    selectThread,
    selectMessage,
    dismissError: () => reportTo(host),
    restoreThread,
    removeThread,
    returnToParent,
    messageLinks,
    submit,
    chooseSuggestion,
    uploadAction: (
      thread: Thread,
      action: Extract<ThreadAction, { type: "uploadChunk" | "cancelUpload" | "answerWithFiles" }>,
    ) => requestAction(thread, action),
    denyWithNote: (thread: Thread, requestId: string, note: string) =>
      requestAction(thread, { type: "denyWithNote", requestId, note }).catch((error) => {
        // The approval can disappear before the agent acknowledges the note.
        report(error);
        throw error;
      }),
    attachImages,
    removeImage,
    rewindThread,
    messageCheckpoint: (
      thread: Thread,
      command: Extract<ThreadAction, { type: "editFromHere" | "forkFromHere" }>,
    ) => action(thread, command),
    listSessions,
    importSession,
    archiveSession,
    inspectSession,
    deleteSession,
    closeListing,
    renameThread,
    disconnect,
    setBrowserAccess,
    setWorkspaceTools,
    selectModel,
    setNextModel,
    setOption,
    confirmApproval,
    setAccessDefault: (thread: Thread, revision: string, expected: string | null, value: string) =>
      requestAction(thread, {
        type: "setAccessDefault",
        provider: thread.provider,
        revision,
        expected,
        value,
      }),
    stopWork,
    answer,
    respond,
    stop,
    continueTask,
    resumeInterrupted,
    resolveQuota,
    retryPrompt,
    dismissPrompt,
    resumeQueue,
    connect,
    manageProviders,
  };
});
export const useChatActions = () => chatActions(useHost());
