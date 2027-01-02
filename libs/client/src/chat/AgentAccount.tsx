import { observeRequest } from "../observeRequest";
import { Question } from "./Question";
import { ResumeQueueButton } from "./PromptQueue";
import { ModelProviders } from "./SessionDialogs";
import * as Dialog from "../Dialog";
import { useEffect, useState } from "react";
import type { Account, AccountRequest } from "../platform/session";
import { TerminalPanel } from "../workspace";
import type { Thread } from "./history";
import { useChatActions, useChats } from "./store";
import { useHost } from "../host/host";
import { useProviderName } from "../agents/agents";

type AccountTarget = { thread: Thread } | { provider: string; workspace: string };
export function AgentAccount(props: AccountTarget & { close: () => void }) {
  const { close } = props;
  const thread = "thread" in props ? props.thread : undefined;
  const { provider, workspace } = "thread" in props ? props.thread : props;
  const host = useHost();
  const providerName = useProviderName();
  const [account, setAccount] = useState<Account>();
  const [id] = useState(() => crypto.randomUUID());
  const [question, setQuestion] =
    useState<Extract<import("@tuki/protocol").ServerMessage, { type: "question" }>>();
  useEffect(
    () => () => {
      void host.platform.release(id);
    },
    [id],
  );
  const [error, setError] = useState("");
  const [login, setLogin] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const { resumeQueue } = useChatActions();
  const queueRevision = useChats((s) => {
    const chat = thread && s.chats[thread.id];
    return chat?.status === "idle" && chat.paused && !chat.uncertainPrompt
      ? chat.queueRevision
      : undefined;
  });
  // The dialog hides the queue. A change behind it needs a new review in chat.
  const [reviewed] = useState(queueRevision);
  const signedIn = /^(?:authenticated|not_required)(?: \/ |$)/.test(account?.state ?? "");
  const [request, setRequest] = useState<AccountRequest>({
    type: "account",
    method: null,
    logout: false,
  });
  useEffect(() => {
    return observeRequest(
      host.platform.agents.account({ id, provider, workspace, browserAccess: false }, request),
      (result) => {
        if (result.type === "question") setQuestion(result);
        else setAccount(result);
      },
      (e) => setError(String(e)),
    );
  }, [provider, workspace, request, id]);
  function submit(method: string | null) {
    setAccount(undefined);
    setConfirm(false);
    setError("");
    setRequest({ type: "account", method, logout: method === null });
  }
  function finishLogin() {
    // The agent signed in on its own, so ask it for the result.
    setLogin(undefined);
    setAccount(undefined);
    setError("");
    setRequest({ type: "account", method: null, logout: false });
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (open) return;
        if (login) finishLogin();
        else close();
      }}
    >
      <Dialog.Surface className={login ? "dialog login-dialog" : "dialog agent-sessions"}>
        <Dialog.Title>{providerName(provider)} account</Dialog.Title>
        <Dialog.Description>
          Authentication is managed by the agent and can affect other apps using this account.
        </Dialog.Description>
        {question ? (
          <Question
            key={question.requestId}
            id={id}
            request={question}
            onAnswer={(action, content) => {
              setQuestion(undefined);
              setRequest({ type: "answer", requestId: question.requestId, action, content });
            }}
          />
        ) : login ? (
          <div className="login-terminal">
            <TerminalPanel root={workspace} login={login} onClose={finishLogin} />
          </div>
        ) : (
          <>
            <p>
              {error ||
                (account?.state === "status_unavailable"
                  ? "This agent does not report sign-in status."
                  : account?.state.replaceAll("_", " ")) ||
                "Contacting agent..."}
            </p>
            {thread && signedIn && queueRevision && reviewed !== queueRevision && (
              <p role="alert">The queue changed. Close this dialog to review it before resuming.</p>
            )}
            {thread && signedIn && queueRevision && reviewed === queueRevision && (
              <p>
                <ResumeQueueButton
                  threadId={thread.id}
                  onClick={() => {
                    void resumeQueue(thread, queueRevision);
                    close();
                  }}
                />
              </p>
            )}
            {account?.quota.map((line, index) => (
              <p key={index}>{line}</p>
            ))}
            {account?.methods.map((m) => (
              <button key={m.id} className="soft-btn" onClick={() => submit(m.id)}>
                {m.name}
              </button>
            ))}
            {account?.terminals.map((m) => (
              <button
                key={m.id}
                className="soft-btn"
                onClick={() => {
                  setConfirm(false);
                  setLogin(m.id);
                }}
              >
                {m.name}
              </button>
            ))}
            {account &&
              !account.methods.length &&
              !account.terminals.length &&
              (account.state === "status_unavailable" || account.state === "unauthenticated") && (
                <p>
                  This agent offers no ACP sign-in method. If it requires credentials, set them up
                  with the provider.
                </p>
              )}
            {thread?.sessionId && (
              <ModelProviders key={JSON.stringify([thread.id, thread.sessionId])} thread={thread} />
            )}
            {account?.canLogout &&
              (confirm ? (
                <>
                  <button autoFocus className="soft-btn" onClick={() => setConfirm(false)}>
                    Cancel sign out
                  </button>
                  <button className="soft-btn danger" onClick={() => submit(null)}>
                    Confirm sign out
                  </button>
                </>
              ) : (
                <button className="soft-btn" onClick={() => setConfirm(true)}>
                  Sign out
                </button>
              ))}
          </>
        )}
        <Dialog.Close className="soft-btn">Close</Dialog.Close>
      </Dialog.Surface>
    </Dialog.Root>
  );
}
