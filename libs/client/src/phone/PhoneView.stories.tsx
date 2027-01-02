import { ThreadProject, ThreadViews } from "../app/ThreadViews";
import { ThreadUndo } from "../app/ThreadDialog";
import { SwipeSettle } from "./SwipeSettle";
import { useState } from "react";
import { flushSync } from "react-dom";
import { expect, fn, waitFor, within } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import { setThreadAccounts } from "../../.storybook/threadAccounts";
import type { ThreadProfile, WorkspaceCommand } from "@tuki/protocol";
import type { Thread } from "../model/model";
import { useChats } from "../chat/store";
import { usePreferences } from "../preferences/store";
import { ExpiryWarning } from "./Expiry";
import { PairPhone, Phone } from "./PhoneView";
import { sampleHosts } from "../../.storybook/hosts";
import "./phone.css";

const origin = "https://workshop.example";
const link = origin + "/#pair=" + "a".repeat(43);
const connect = fn(async (_value: string, _name: string) => {});
const forget = fn(async () => {});
const share = fn(async (_markdown: string) => {});
const request = fn(async (_command: unknown): Promise<ThreadProfile | undefined> => undefined);
const query = fn(async () => ({ type: "paths", paths: [] }));
const thread: Thread = {
  id: "maps",
  workspace: "D:/projects/trails",
  provider: "codex",
  title: "Trail map",
  updated: Date.now(),
  draft: "",
};
const meta = preview.meta({
  title: "Workspace/Phone",
  tags: ["phone"],
  decorators: [
    (Story) => (
      <div style={{ width: "min(100%, 390px)", margin: "auto" }}>
        <Story />
      </div>
    ),
  ],
  async beforeEach() {
    // The shared reply renders as plain text while its Markdown renderer loads.
    await import("../chat/Answer");
    const previous = window.tuki;
    const state = useChats.getState();
    const preferences = usePreferences.getState();
    usePreferences.setState({ labThreadProfiler: false });
    connect.mockReset();
    forget.mockReset();
    share.mockReset();
    request.mockReset();
    query.mockClear();
    Object.assign(window, {
      tuki: {
        capabilities: {},
        exportThread: share,
        remote: { request, setDraft: fn() },
        workspace: { query },
      },
    });
    const entry = { threadId: thread.id, time: thread.updated };
    useChats.setState({
      disconnected: false,
      error: undefined,
      selected: thread.id,
      projects: [thread.workspace],
      threads: {
        maps: thread,
        archive: { ...thread, id: "archive", title: "Winter route", archived: true },
      },
      chats: {
        maps: {
          status: "ready",
          permissions: [],
          queue: [],
          images: [],
          options: [],
          commands: [
            { name: "review", description: "Review changes", hint: "" },
            { name: "$routes", description: "Check trails", hint: "" },
          ],
          paused: false,
          browserAccess: false,
          entries: [
            {
              ...entry,
              position: 1,
              type: "user",
              text: "Check the new route.",
              messageId: "first",
            },
            {
              ...entry,
              position: 2,
              type: "agent",
              text: "The **river trail** now connects both picnic areas. All route checks passed.",
            },
          ],
        },
      },
    });
    return () => {
      Object.assign(window, { tuki: previous });
      useChats.setState(state, true);
      usePreferences.setState(preferences);
    };
  },
});

export const Pairing = meta.story({
  render: () => (
    <PairPhone value="" error="" browser={false} connect={connect} scan={async () => link} />
  ),
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: "Pair device" });
    await expect(button).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Scan QR code" }));
    await expect(await canvas.findByText(origin)).toBeVisible();
    await expect(connect).not.toHaveBeenCalled();
    const name = canvas.getByLabelText("Device name");
    await userEvent.clear(name);
    await expect(button).toBeDisabled();
    await userEvent.type(name, "Trail phone");
    await userEvent.click(button);
    await expect(connect).toHaveBeenCalledExactlyOnceWith(link, "Trail phone");
    await waitFor(() => expect(button).toBeEnabled());
  },
});

export const CameraUnavailable = meta.story({
  render: () => (
    <PairPhone
      value=""
      error=""
      browser={false}
      connect={connect}
      scan={async () => {
        throw new Error("Private camera diagnostic");
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Scan QR code" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Check camera access or paste the link.",
    );
    await expect(canvas.queryByText(/Private camera diagnostic/)).toBeNull();
    await expect(canvas.getByLabelText("Private pairing link")).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Pair device" })).toBeDisabled();
    await expect(connect).not.toHaveBeenCalled();
  },
});

async function nameBrowser(userEvent: {
  clear: (element: HTMLElement) => Promise<void>;
  type: (element: HTMLElement, text: string) => Promise<void>;
}) {
  const name = within(document.body).getByLabelText("Device name");
  await expect((name as HTMLInputElement).value).toMatch(/^[a-zA-Z ]+ [0-9A-F]{4}$/);
  await userEvent.clear(name);
  await userEvent.type(name, "Workshop browser");
  await expect(name).toHaveValue("Workshop browser");
  name.blur();
}

export const InvalidPairingLink = meta.story({
  render: () => <PairPhone value="" error="" browser connect={connect} />,
  play: async ({ canvas, userEvent }) => {
    await nameBrowser(userEvent);
    await userEvent.type(canvas.getByLabelText("Private pairing link"), link);
    await expect(canvas.getByRole("alert")).toHaveTextContent("from your computer for this site");
    await expect(canvas.getByRole("button", { name: "Pair device" })).toBeDisabled();
    await expect(canvas.queryByText(origin)).toBeNull();
    await expect(connect).not.toHaveBeenCalled();
  },
});

export const Connecting = meta.story({
  render: () => <PairPhone value={link} error="" browser={false} connect={connect} />,
  play: async ({ canvas, userEvent }) => {
    connect.mockReturnValueOnce(new Promise(() => {}));
    await userEvent.click(canvas.getByRole("button", { name: "Pair device" }));
    await expect(connect).toHaveBeenCalledExactlyOnceWith(link, "My phone");
    await expect(canvas.getByRole("button", { name: /Connecting/ })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Try reconnecting" })).toBeDisabled();
    await expect(canvas.getByLabelText("Device name")).toHaveAttribute("readonly");
    await expect(canvas.getByLabelText("Private pairing link")).toHaveAttribute("readonly");
  },
});

export const PairingFailed = meta.story({
  render: () => <PairPhone value={link} error="" browser={false} connect={connect} />,
  play: async ({ canvas, userEvent }) => {
    connect.mockRejectedValueOnce(new Error("Use a fresh pairing link from your Tuki host."));
    await userEvent.click(canvas.getByRole("button", { name: "Pair device" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Use a fresh pairing link");
    await expect(canvas.getByRole("button", { name: "Pair device" })).toBeEnabled();
    await expect(canvas.getByLabelText("Private pairing link")).not.toHaveAttribute("readonly");
  },
});

// The host reloads to the pairing screen only after it has forgotten the device.
function PairedPhone({ expires }: { expires?: number }) {
  const [paired, setPaired] = useState(true);
  return paired ? (
    <Phone
      origin={origin}
      expires={expires}
      forget={async () => {
        await forget();
        setPaired(false);
      }}
    />
  ) : (
    <PairPhone value="" error="" browser connect={connect} />
  );
}

async function reviewDisconnect(click: (element: HTMLElement) => Promise<void>) {
  const ui = within(document.body);
  await click(await ui.findByRole("button", { name: "Thread options" }));
  await click(ui.getByRole("button", { name: "Disconnect this device" }));
  await expect(ui.getByText("Disconnect this device?")).toBeVisible();
  await expect(ui.getByText(/permanently deletes private sketches/)).toHaveTextContent(
    "Synced drafts and messages stay on your computer.",
  );
  await expect(ui.getByText(/need a new pairing link/)).toHaveTextContent(origin);
  await expect(forget).not.toHaveBeenCalled();
  return ui.getByRole("button", { name: "Disconnect" });
}

export const DisconnectConfirmation = meta.story({
  render: () => <PairedPhone />,
  play: async ({ canvas, userEvent }) => {
    await expect(await reviewDisconnect(userEvent.click)).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});

export const DisconnectPending = meta.story({
  render: () => <PairedPhone />,
  play: async ({ canvas, userEvent }) => {
    forget.mockReturnValueOnce(new Promise(() => {}));
    const confirm = await reviewDisconnect(userEvent.click);
    await userEvent.click(confirm);
    await expect(confirm).toBeDisabled();
    await expect(confirm).toHaveTextContent("Disconnecting…");
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await userEvent.click(confirm);
    await expect(forget).toHaveBeenCalledOnce();
    await expect(canvas.queryByText("Pair with your computer")).toBeNull();
  },
});

async function expectUnpaired() {
  const ui = within(document.body);
  await expect(await ui.findByRole("heading", { name: "Pair with your computer" })).toBeVisible();
  await expect(ui.getByLabelText("Private pairing link")).toHaveValue("");
  await expect(ui.getByRole("button", { name: "Pair device" })).toBeDisabled();
  await expect(ui.queryByText("Disconnect this device?")).toBeNull();
  await expect(ui.queryByLabelText("Message")).toBeNull();
  await expect(ui.queryByRole("alert")).toBeNull();
}

export const Disconnected = meta.story({
  render: () => <PairedPhone />,
  play: async ({ mount, userEvent }) => {
    const day = 86400000;
    const early = await mount(<ExpiryWarning expires={Date.now() + 8 * day} />);
    await expect(early.queryByText(/Browser access expires/)).toBeNull();
    const phone = await mount(<PairedPhone expires={Date.now() + 6 * day} />);
    await expect(phone.getByText(/Browser access expires/)).toBeVisible();
    await userEvent.click(phone.getByRole("button", { name: "Dismiss browser expiry warning" }));
    await expect(phone.queryByText(/Browser access expires/)).toBeNull();
    await userEvent.click(await reviewDisconnect(userEvent.click));
    await expectUnpaired();
    await expect(phone.queryByText(/Browser access expires/)).toBeNull();
    await nameBrowser(userEvent);
    await expect(forget).toHaveBeenCalledOnce();
  },
});

async function failedDisconnect(click: (element: HTMLElement) => Promise<void>) {
  const ui = within(document.body);
  const reason = "Private network details";
  forget.mockRejectedValueOnce(new Error(reason));
  const confirm = await reviewDisconnect(click);
  await click(confirm);
  const alert = await ui.findByRole("alert");
  await expect(alert).toHaveTextContent("Check Phone access on your computer.");
  await expect(alert).not.toHaveTextContent(reason);
  await expect(confirm).toHaveTextContent("Try again");
  await expect(confirm).toBeEnabled();
  await expect(ui.getByRole("button", { name: "Cancel" })).toBeEnabled();
  await expect(forget).toHaveBeenCalledOnce();
  return confirm;
}

export const DisconnectFailed = meta.story({
  render: () => <PairedPhone />,
  play: async ({ userEvent }) => {
    const confirm = await failedDisconnect(userEvent.click);
    await userEvent.unhover(confirm);
    await expect(within(document.body).queryByRole("tooltip")).toBeNull();
  },
});

export const DisconnectRetry = meta.story({
  render: () => <PairedPhone />,
  play: async ({ userEvent }) => {
    await userEvent.click(await failedDisconnect(userEvent.click));
    await expectUnpaired();
    await nameBrowser(userEvent);
    await expect(forget).toHaveBeenCalledTimes(2);
  },
});

export const Reconnecting = meta.story({
  beforeEach() {
    Object.assign(window.tuki, { phone: true });
  },
  render: () => <Phone origin={origin} forget={forget} />,
  play: async ({ canvas, userEvent, canvasElement }) => {
    const { chats } = useChats.getState();
    const chat = chats.maps!;
    const entries = Array.from({ length: 300 }, (_, position) => ({
      ...chat.entries[0]!,
      position,
      type: "user" as const,
      messageId: String(position),
      text: "Trail " + position,
    }));
    useChats.setState({ chats: { maps: { ...chat, entries } } });
    await canvas.findByText("Trail 299");
    const scroll = canvasElement.querySelector(".transcript-scroll")!;
    const bottom = () => scroll.scrollHeight - scroll.clientHeight;
    // The last row mounts before the virtualizer finishes following the append.
    // Wait for two frames at the same end before scrolling away from it.
    await waitFor(async () => {
      const end = bottom();
      for (let frame = 0; frame < 2; frame++) {
        await new Promise(requestAnimationFrame);
        if (end <= 0 || bottom() !== end || Math.abs(scroll.scrollTop - end) > 1)
          throw new Error("Waiting for the transcript to settle at the latest message");
      }
    });
    scroll.scrollTo(0, 0);
    await canvas.findByText("Trail 0");
    flushSync(() => useChats.setState({ disconnected: true }));
    useChats.setState({
      disconnected: false,
      chats: { maps: { ...chat, entries: entries.slice(250), historyStart: 250 } },
    });
    const back = { name: "Load history and return to my place" };
    request.mockRejectedValueOnce(new Error("History changed."));
    await userEvent.click(await canvas.findByRole("button", back));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("History changed.");
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    request.mockClear();
    await userEvent.click(await canvas.findByRole("button", back));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "loadHistory",
      threadId: "maps",
      before: 250,
      all: true,
    });
    // The first position was reused while this viewer was disconnected.
    useChats.setState({
      chats: {
        maps: {
          ...chat,
          entries: [{ ...entries[0]!, text: "Different route" }, ...entries.slice(1)],
        },
      },
    });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Couldn’t restore your place");
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    useChats.setState({ chats });
    request.mockClear();
    await userEvent.type(await canvas.findByLabelText("Message"), "Add a trail");
    const send = canvas.getByRole("button", { name: "Send message" });
    await expect(send).toBeEnabled();
    useChats.setState({ disconnected: true });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Reconnecting");
    await expect(send).toBeDisabled();
    await expect(await canvas.findByText("river trail", { selector: "strong" })).toBeVisible();
    await expect(canvas.getByLabelText("Message")).toHaveValue("Add a trail");
    await expect(canvas.queryByRole("button", { name: "Dismiss" })).toBeNull();
    await expect(request).not.toHaveBeenCalled();
  },
});

export const EmptyThreadOptions = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  beforeEach() {
    useChats.setState(({ chats }) => ({ chats: { maps: { ...chats.maps!, entries: [] } } }));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Thread options" }));
    await expect(canvas.getByRole("button", { name: "Find in thread" })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Share conversation" })).toBeDisabled();
    await expect(canvas.queryByRole("button", { name: "Timeline" })).toBeNull();
    const reader = canvas.getByRole("button", { name: "Screen reader" });
    await userEvent.click(reader);
    const dialog = await within(document.body).findByRole("dialog", { name: "On this device" });
    await expect(within(dialog).getByRole("button", { name: "Status only" })).toBeVisible();
    await expect(within(dialog).queryByRole("heading", { name: "Notifications" })).toBeNull();
    await expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(reader).toHaveFocus());
    await expect(canvas.getByRole("button", { name: "Disconnect this device" })).toBeEnabled();
    for (const label of [canvas.getByText(/Show each paragraph/), canvas.getByText(origin)]) {
      await expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
      await expect(label.scrollHeight).toBeLessThanOrEqual(label.clientHeight);
    }
    await expect(share).not.toHaveBeenCalled();
  },
});

export const LiveTimeline = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  beforeEach() {
    usePreferences.setState({ labThreadProfiler: true });
    const categories: ThreadProfile["totals"]["categories"] = [
      { category: "execute", ms: 3000, toolMs: 3000, count: 1 },
      { category: "approval", ms: 1000, count: 1 },
      { category: "read", ms: 0, toolMs: 1, count: 2 },
    ];
    request.mockResolvedValue({
      threadId: thread.id,
      revision: 1,
      more: false,
      totals: { workedMs: 3000, betweenMs: 0, waitedMs: 1000, categories },
      toolTitles: { 2: "Run the full route test suite with extended trail coverage" },
      turns: [
        {
          id: "route",
          started: Date.parse("2026-11-14T09:44:00Z"),
          durationMs: 4000,
          queuedMs: 0,
          betweenMs: 0,
          entry: 1,
          prompt: "Check the new route.",
          rewound: false,
          active: true,
          flags: [],
          categories,
          spans: [
            { category: "execute", offsetMs: 0, ms: 1000, entry: 2, status: "unfinished" },
            { category: "approval", offsetMs: 1000, ms: 1000, entry: null, status: null },
            { category: "execute", offsetMs: 2000, ms: 2000, entry: 2, status: "unfinished" },
            { category: "read", offsetMs: 3000, ms: 0, entry: 3, status: "failed" },
            { category: "read", offsetMs: 3999, ms: 1, entry: 4, status: "completed" },
          ],
        },
      ],
    });
    useChats.setState(({ chats }) => ({ chats: { maps: { ...chats.maps!, status: "working" } } }));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Thread options" }));
    await userEvent.click(canvas.getByRole("button", { name: "Timeline" }));
    const panel = within(canvas.getByRole("region", { name: "Timeline" }));
    await expect(await panel.findByText("In progress")).toBeVisible();
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "loadProfile",
      threadId: thread.id,
      limit: 50,
    });
    await expect(panel.getByRole("row", { name: /Execute 3s 75% 1/ })).toBeVisible();
    await userEvent.click(panel.getByText("Check the new route."));
    await expect(
      await panel.findByRole("button", { name: /Run the full route.*paused/ }),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", { name: /Run the full route.*unfinished/ }),
    ).toBeVisible();
    await expect(panel.getByRole("button", { name: /Read failed 0s/ })).toBeVisible();
    const timeline = canvas.getByRole("region", { name: "Timeline" });
    const list = panel.getByRole("list", { name: "Turn timeline" });
    const bars = list.querySelectorAll(".time-interval");
    await expect(bars).toHaveLength(4);
    const last = bars[3]!.getBoundingClientRect();
    await expect(last.width).toBeGreaterThanOrEqual(1);
    await expect(last.right).toBeCloseTo(list.getBoundingClientRect().right, 1);
    await expect(timeline.scrollWidth).toBeLessThanOrEqual(timeline.clientWidth);
    const opening = list.closest("details")!.getAnimations({ subtree: true });
    await Promise.all(opening.map((animation) => animation.finished));
    timeline.scrollTop = timeline.scrollHeight;
    await expect(canvas.getByRole("button", { name: "Back to chat" })).toBeEnabled();
  },
});

const atlas = "D:/projects/atlas";
export const ThreadAttention = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  beforeEach() {
    useChats.setState({
      threads: {
        maps: {
          ...thread,
          waiting: true,
          organization: { type: "snoozed", until: thread.updated + 3600000 },
        },
        review: {
          ...thread,
          id: "review",
          workspace: atlas,
          title: "Review landmarks",
          waiting: true,
        },
        paths: { ...thread, id: "paths", title: "Check paths", unread: true },
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    const threads = canvas.getByRole("button", { name: "Threads" });
    await expect(threads).toHaveAccessibleDescription("1 need attention");
    await userEvent.click(threads);
    await expect(canvas.queryByText("Snoozed")).toBeNull();
    await expect(canvas.getByText("Check paths")).toBeVisible();
    await expect(canvas.getByText("Review landmarks")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /^Trail map/ }));
    await expect(request).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    await expect(canvas.getByText("Check paths")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Mark all as read" })).toBeVisible();
  },
});

export const LinkedComputers = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  beforeEach() {
    useChats.setState({ hosts: sampleHosts(thread.id, thread.workspace) });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    const original = useChats.getState().threads;
    const hosts = useChats.getState().hosts!;
    const studio = hosts.linked.get("studio")!;
    const projects = [
      ...studio.projects,
      { id: "west", root: "D:/west/trails", primary: true, name: "Trails" },
    ];
    const linked = new Map(hosts.linked).set("studio", { ...studio, projects });
    useChats.setState({ hosts: { ...hosts, linked } });
    const rows = within(await canvas.findByRole("region", { name: "Studio · View only" }));
    await expect(await rows.findByText("Trails · projects")).toBeVisible();
    await expect(rows.getByText("Trails · west")).toBeVisible();
    await expect(
      within(canvas.getByRole("region", { name: "Cabin · View only" })).getByText("Trails"),
    ).toBeVisible();
    useChats.setState({
      hosts,
      threads: {
        maps: { ...thread, waiting: true },
        ridge: { ...thread, id: "ridge", title: "Ridge notes", waiting: true },
      },
    });
    request.mockClear();
    await userEvent.click(await canvas.findByRole("button", { name: /^Ridge notes/ }));
    await userEvent.click(canvas.getByRole("button", { name: /^Trail map/ }));
    await expect(request.mock.calls.map(([cmd]) => (cmd as { threadId: string }).threadId)).toEqual(
      ["ridge", "maps"],
    );
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    await expect(canvas.getByRole("searchbox")).toBeVisible();
    useChats.setState({ threads: original });
    await expect(canvas.getByText("Winter route")).toBeVisible();
    await expect(canvas.getByText("Offline")).toBeVisible();
    await expect(canvas.getByText("Trail map")).toBeVisible();
    const search = canvas.getByRole("searchbox", { name: "Search threads" });
    const studioRows = within(canvas.getByRole("region", { name: "Studio · View only" }));
    await userEvent.click(studioRows.getByText("Trails"));
    await expect(studioRows.getByText("Survey the east trail")).not.toBeVisible();
    await userEvent.type(search, "detour");
    await expect(canvas.getByText("Side chat · Detour options")).toBeVisible();
    await expect(canvas.getByText("Survey the east trail")).toBeVisible();
    await userEvent.clear(search);
    await userEvent.type(search, "survey");
    await expect(canvas.queryByText("Winter route")).toBeNull();
    await expect(canvas.getByText("Survey the east trail")).toBeVisible();
    await userEvent.clear(search);
    await expect(canvas.getByText("Winter route")).toBeVisible();
  },
});

export const SettleControls = meta.story({
  beforeEach() {
    useChats.setState({
      threadUndo: { id: "undo", threadId: thread.id, title: thread.title, message: "Settled" },
    });
  },
  render: () => {
    const [selected, setSelected] = useState<"snoozed" | "settled">();
    return (
      <div className="phone-directory">
        <div className="phone-list">
          <div className="phone-threads">
            <SwipeSettle settle={() => setSelected("settled")}>
              <button onClick={() => setSelected(undefined)}>
                {selected && <ThreadProject icon="TRLS" scratch={false} />}
                Creek repairs
              </button>
            </SwipeSettle>
          </div>
        </div>
        <ThreadUndo />
        <ThreadViews
          snoozed={2}
          settled={3}
          selected={selected}
          toggle={(v) => setSelected(v === selected ? undefined : v)}
        />
      </div>
    );
  },
  play: async ({ canvas, userEvent }) => {
    const settled = canvas.getByRole("button", { name: "Settled" });
    await userEvent.click(settled);
    await expect(settled).toHaveAttribute("aria-pressed", "true");
    const icon = canvas.getByText("TRLS");
    await expect(icon).toBeVisible();
    await expect(icon.scrollWidth).toBeLessThanOrEqual(icon.clientWidth);
    await userEvent.click(canvas.getByRole("button", { name: "Creek repairs" }));
    await expect(canvas.queryByText("TRLS")).toBeNull();
    await expect(settled).toHaveAttribute("aria-pressed", "false");
    await expect(canvas.getByRole("status")).toHaveTextContent(thread.title);
    await expect(canvas.getByRole("button", { name: "Undo" })).toBeEnabled();
  },
});

export const OrganizedThreads = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  beforeEach() {
    usePreferences.setState({ projectIcons: { [atlas]: "AT" } });
    useChats.setState({
      threads: {
        maps: thread,
        creek: {
          ...thread,
          id: "creek",
          title: "Creek repairs",
          unread: true,
          pinned: true,
          updated: thread.updated - 5000,
        },
        review: {
          ...thread,
          id: "review",
          workspace: atlas,
          title: "Review landmarks",
          organization: { type: "snoozed", until: thread.updated + 3600000 },
        },
        paths: { ...thread, id: "paths", title: "Check paths", organization: { type: "settled" } },
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    const rows = canvas.getByRole("navigation", { name: "Threads" });
    canvas.getByRole("searchbox", { name: "Search threads" }).focus();
    await expect(rows.querySelector(".phone-threads button")).toHaveTextContent("Creek repairs");
    await expect(rows.querySelector(".phone-threads time")).toBeVisible();
    await expect(rows.querySelector(".phone-threads [aria-label=Unread]")).toBeVisible();
    await expect(canvas.getByLabelText("Pinned")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Snoozed" }));
    await expect(rows.querySelector(".phone-threads time[title^=Wakes]")).toBeVisible();
    await expect(rows.querySelector(".thread-project")).toHaveTextContent("AT");
    await expect(rows.querySelector(".thread-info")).not.toHaveTextContent("AT");
    const { threads, projectFolders } = useChats.getState();
    flushSync(() => {
      usePreferences.setState({ projectIcons: { [atlas]: "TRLS", [checkout]: "OLD" } });
      useChats.setState({
        projectFolders: [
          { id: "atlas", root: atlas, name: "Atlas", kind: "external", primary: true },
          { id: "atlas", root: checkout, name: "Atlas", kind: "worktree", primary: false },
        ],
        threads: { ...threads, review: { ...threads.review!, workspace: checkout } },
      });
    });
    const icon = rows.querySelector(".thread-project")!;
    await expect(icon).toHaveTextContent("TRLS");
    await expect(icon.scrollWidth).toBeLessThanOrEqual(icon.clientWidth);
    flushSync(() => {
      usePreferences.setState({ projectIcons: { [atlas]: "AT" } });
      useChats.setState({ threads, projectFolders });
    });
    await expect(
      canvas.getByRole("heading", { name: "Snoozed" }).nextElementSibling,
    ).toHaveTextContent("Review landmarks");
    await userEvent.click(canvas.getByRole("button", { name: "Settled" }));
    await expect(rows.querySelector(".thread-project svg")).toBeVisible();
    await expect(
      canvas.getByRole("heading", { name: "Settled" }).nextElementSibling,
    ).toHaveTextContent("Check paths");
    await userEvent.click(canvas.getByRole("button", { name: "Settled" }));
    await expect(request).not.toHaveBeenCalled();
  },
});

const checkout = "D:/trees/forecast";
export const ThreadList = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  beforeEach() {
    useChats.setState(({ threads }) => ({
      projects: [thread.workspace, atlas, checkout],
      automatedWorktrees: [checkout],
      projectFolders: [
        { id: "atlas", root: atlas, name: "Field guide", kind: "external", primary: true },
        { id: "atlas", root: checkout, name: "Field guide", kind: "worktree", primary: false },
      ],
      threads: {
        ...threads,
        review: {
          ...thread,
          id: "review",
          workspace: atlas,
          title: "Review landmarks",
          updated: thread.updated - 1000,
          waiting: true,
        },
        paths: { ...thread, id: "paths", title: "Check paths", busy: true },
        writing: {
          ...thread,
          id: "writing",
          title: "New thread",
          noHistory: true,
          draft: "Water stops",
        },
        photo: {
          ...thread,
          id: "photo",
          title: "New thread",
          noHistory: true,
          draft: "",
          hasAttachments: true,
        },
        empty: { ...thread, id: "empty", title: "New thread", noHistory: true, draft: "" },
        draft: { ...thread, id: "draft", title: "Unsent draft", transient: true },
      },
    }));
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    const list = canvas.getByRole("navigation", { name: "Threads" });
    const rows = within(list);
    const search = rows.getByRole("searchbox", { name: "Search threads" });
    const prior = useChats.getState().threads;
    const scheduled = {
      ...thread,
      title: "Forecast",
      scheduleId: "weather",
      scheduleStatus: "completed" as const,
    };
    useChats.setState({
      threads: {
        ...prior,
        first: { ...scheduled, id: "first", busy: true, pinned: true },
        second: { ...scheduled, id: "second" },
      },
    });
    const forecasts = useChats.getState().threads;
    const wind = { ...thread, sideChat: true, id: "wind", title: "Wind speed", parentId: "first" };
    useChats.setState({
      threads: {
        ...forecasts,
        wind: { ...wind, waiting: true },
        gust: { ...wind, id: "gust", title: "Wind gusts", parentId: "second" },
      },
    });
    await expect(
      await rows.findByRole("button", { name: /Wind speed.*Needs attention/ }),
    ).toBeVisible();
    useChats.setState(({ threads }) => ({ threads: { ...threads, wind } }));
    await userEvent.type(search, "Wind");
    await expect(rows.getByText("Wind speed")).toBeVisible();
    await expect(rows.getByText("Wind gusts")).toBeVisible();
    await userEvent.clear(search);
    useChats.setState({ threads: forecasts });
    await userEvent.click(await rows.findByRole("button", { name: /Forecast.*2 runs/ }));
    const runs = rows.getAllByRole("button", { name: /Forecast.*completed/ });
    await expect(runs).toHaveLength(2);
    const working = rows.getByRole("button", { name: /Forecast.*completed.*Working/ });
    await expect(within(working).getByLabelText("Pinned")).toBeVisible();
    useChats.setState({ threads: prior });
    await expect(rows.queryByText("Winter route")).toBeNull();
    await expect(rows.queryByText("Unsent draft")).toBeNull();
    await expect(rows.queryByText("Empty draft")).toBeNull();
    await expect(rows.getByText("Draft · Attachments")).toBeVisible();
    await userEvent.type(search, "water");
    await expect(rows.getByText("Draft · Water stops")).toBeVisible();
    await expect(rows.queryByText("Draft · Attachments")).toBeNull();
    await userEvent.clear(search);
    useChats.setState(({ threads }) => {
      const copy = { ...threads };
      delete copy.writing;
      delete copy.photo;
      return { threads: copy };
    });
    await userEvent.type(search, "MAP");
    await expect(rows.getByRole("button", { name: /^Trail map/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(rows.queryByText("Review landmarks")).toBeNull();
    await userEvent.clear(search);
    await userEvent.type(search, "atlas");
    await expect(rows.getByRole("button", { name: /^Review landmarks/ })).toHaveTextContent(
      "Needs attention",
    );
    await expect(rows.queryByText(thread.title)).toBeNull();
    await userEvent.clear(search);
    await expect(request).not.toHaveBeenCalled();
    const project = rows.getByRole("combobox", { name: "New thread in project" });
    const folders = useChats.getState().projectFolders;
    const other = {
      id: "other",
      root: "D:/west/atlas",
      name: "Field guide",
      primary: true,
      kind: "external" as const,
    };
    useChats.setState({ projectFolders: [...folders!, other] });
    await expect(await rows.findByRole("option", { name: "projects · Field guide" })).toHaveValue(
      atlas,
    );
    await expect(
      rows.getByRole("button", { name: /Review landmarks.*projects · Field guide/ }),
    ).toBeVisible();
    const titles = usePreferences.getState().projectTitles;
    usePreferences.setState({ projectTitles: { ...titles, [other.root]: "Garden" } });
    await waitFor(() =>
      expect(rows.getByRole("option", { name: "Field guide" })).toHaveValue(atlas),
    );
    useChats.setState({ projectFolders: folders });
    usePreferences.setState({ projectTitles: titles });
    const automated = rows.getByRole<HTMLOptionElement>("option", {
      name: "forecast · Field guide",
    });
    await checked(expect(automated).toHaveValue(checkout), { automated: automated.value });
    useChats.setState({ automatedWorktrees: [] });
    await waitFor(() => expect(automated).not.toBeInTheDocument());
    await checked(expect(rows.getByRole("option", { name: "Field guide" })).toHaveValue(atlas), {
      remaining: Array.from(project.querySelectorAll("option"), (option) => option.value).filter(
        Boolean,
      ),
    });
    request.mockRejectedValueOnce(new Error("The project could not be opened."));
    await userEvent.selectOptions(project, atlas);
    await checked(
      expect(request).toHaveBeenCalledExactlyOnceWith({
        type: "newThread",
        root: atlas,
        provider: null,
        draft: "",
        parentId: null,
      }),
      { created: request.mock.calls },
    );
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "The project could not be opened.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(project).toHaveDisplayValue("Choose a project");
    await expect(project).toBeEnabled();
    await expect(rows.getByRole("button", { name: /^Trail map/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(rows.getByRole("button", { name: /^Check paths/ })).toHaveTextContent("Working");
    await expect(list.querySelector(".phone-threads button")).toHaveTextContent("Review landmarks");
    await expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
  },
});

export const NoProjects = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  beforeEach() {
    const root = "D:/scratch/chat";
    useChats.setState({
      projects: [],
      projectFolders: [{ id: null, root, name: "No Project", kind: "scratch", primary: false }],
      threads: { maps: { ...thread, workspace: root } },
    });
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("No Project")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Changes" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    await expect(canvas.queryByRole("combobox", { name: "New thread in project" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "New thread" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: /^Trail map/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(request).not.toHaveBeenCalled();
  },
});

export const FindInHistory = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  play: async ({ canvas, userEvent }) => {
    const chat = useChats.getState().chats.maps!;
    useChats.setState({
      chats: { maps: { ...chat, historyStart: 2, entries: chat.entries.slice(1) } },
    });
    await userEvent.click(canvas.getByRole("button", { name: "Thread options" }));
    const find = canvas.getByRole("button", { name: "Find in thread" });
    const exportChat = canvas.getByRole("button", { name: "Share conversation" });
    request.mockRejectedValueOnce(new Error("History changed. Open the conversation again."));
    await userEvent.click(exportChat);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("History changed");
    await expect(share).not.toHaveBeenCalled();
    await expect(exportChat).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss" }));
    request.mockClear();
    await userEvent.click(find);
    await expect(canvas.getByRole("status", { name: "Conversation history" })).toHaveTextContent(
      "Loading earlier messages",
    );
    await expect(find).toBeDisabled();
    await expect(exportChat).toBeDisabled();
    await userEvent.click(exportChat);
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "loadHistory",
      threadId: "maps",
      before: 2,
      all: true,
    });
    await expect(canvas.queryByRole("searchbox")).toBeNull();
    useChats.setState({ chats: { maps: chat } });
    const input = await canvas.findByRole("searchbox", { name: "Find in thread" });
    await userEvent.type(input, "new route");
    await expect(canvas.getByText("1 of 1")).toBeVisible();
    await expect(canvas.getByText("Check the new route.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Next match" })).toBeDisabled();
    await expect(await canvas.findByText("river trail", { selector: "strong" })).toBeVisible();
  },
});

export const NextModel = meta.story({
  render: () => (
    <div style={{ width: "min(100%, 320px)" }}>
      <Phone origin={origin} forget={forget} />
    </div>
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    const current = useChats.getState().chats.maps!;
    const mode = (value: string) => ({
      id: "mode",
      name: "Approvals",
      value,
      boolean: false,
      choices: [
        { id: "auto", name: "Auto" },
        { id: "danger-full-access", name: "Full access" },
      ],
    });
    const settings = [
      {
        id: "model",
        name: "Model",
        value: "meadow",
        boolean: false,
        choices: [
          { id: "meadow", name: "GPT-7.2 Meadow" },
          { id: "fern", name: "Fern 2.1 Long Context Research Preview Extended" },
        ],
      },
      {
        id: "reasoning_effort",
        name: "Effort",
        value: "low",
        boolean: false,
        choices: [
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
        ],
      },
    ];
    useChats.setState({
      chats: {
        maps: {
          ...current,
          options: [...settings, mode("auto")],
          pendingMode: "danger-full-access",
        },
      },
    });
    await expect(await canvas.findByText("Meadow 7.2")).toBeVisible();
    await expect(canvas.getByText("Low")).toBeVisible();
    await expect(canvas.queryByText("Full access")).toBeNull();
    useChats.setState({
      chats: {
        maps: {
          ...current,
          status: "working",
          options: [...settings, mode("danger-full-access")],
          pendingMode: "auto",
          nextModel: { model: "fern", effort: "high" },
        },
      },
    });
    await userEvent.type(canvas.getByLabelText("Message"), "Add a legend");
    const label = await canvas.findByText("Fern 2.1 Long Context Research Preview Extended");
    await expect(label).toBeVisible();
    await expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
    const level = canvas.getByText("High");
    await expect(level).toBeVisible();
    await expect(level.scrollWidth).toBeLessThanOrEqual(level.clientWidth);
    await expect(level.getBoundingClientRect().right).toBeLessThanOrEqual(
      canvasElement.querySelector(".compose-tools")!.getBoundingClientRect().right,
    );
    await expect(canvas.queryByText("Full access")).toBeNull();
    await expect(canvas.queryByRole("button", { name: /Select model/ })).toBeNull();
    const queue = canvas.getByRole("button", { name: "Queue message" });
    await expect(queue).toBeEnabled();
    await expect(queue.getBoundingClientRect().top).toBeLessThan(
      level.getBoundingClientRect().bottom,
    );
    await expect(queue.getBoundingClientRect().bottom).toBeGreaterThan(
      level.getBoundingClientRect().top,
    );
    await expect(canvas.queryByRole("button", { name: "Stop" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Steer" })).toBeNull();
    await expect(await canvas.findByText("river trail", { selector: "strong" })).toBeVisible();
    const tools = canvasElement.querySelector(".compose-tools")!;
    await expect(tools.scrollWidth).toBeLessThanOrEqual(tools.clientWidth);
    await expect(request).not.toHaveBeenCalled();
  },
});

function nativePhone() {
  let enabled = false;
  return {
    enabled: () => enabled,
    share: fn(async (value: boolean) => {
      enabled = value;
    }),
    speak: fn(async (_text: string) => {}),
    interrupt: fn(async () => {}),
  };
}
const watch = nativePhone();
const waiting = nativePhone();
const reading = nativePhone();
const failing = nativePhone();
const offline = nativePhone();

export const WatchAccess = meta.story({
  render: () => <Phone origin={origin} forget={forget} companion={watch} />,
  beforeEach: async () => {
    await watch.share(false);
    watch.share.mockClear();
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByLabelText("Thread options"));
    const toggle = canvas.getByRole("button", { name: /Watch and widgets/ });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);
    await expect(watch.share).toHaveBeenCalledExactlyOnceWith(true);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "true"));
    await userEvent.click(toggle);
    await expect(watch.share).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "false"));
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "true"));
    // Opening a conversation from the watch leaves the menu.
    window.dispatchEvent(new Event("tuki-show-chat"));
    await expect(await canvas.findByRole("textbox", { name: "Message" })).toBeVisible();
    await userEvent.click(canvas.getByLabelText("Thread options"));
    await userEvent.unhover(canvas.getByRole("button", { name: /Watch and widgets/ }));
  },
});

export const WatchPending = meta.story({
  render: () => <Phone origin={origin} forget={forget} companion={waiting} />,
  play: async ({ canvas, userEvent }) => {
    waiting.share.mockImplementationOnce(() => new Promise(() => {}));
    await userEvent.click(canvas.getByLabelText("Thread options"));
    const toggle = canvas.getByRole("button", { name: /Watch and widgets/ });
    await userEvent.click(toggle);
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveTextContent("Updating");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
  },
});

export const Speaking = meta.story({
  render: () => <Phone origin={origin} forget={forget} companion={reading} />,
  play: async ({ canvas, userEvent }) => {
    reading.speak.mockClear().mockImplementation(() => new Promise(() => {}));
    reading.interrupt.mockClear();
    await userEvent.click(canvas.getByLabelText("Thread options"));
    await userEvent.click(canvas.getByText("Read latest reply"));
    await expect(reading.speak).toHaveBeenCalledExactlyOnceWith(
      "The **river trail** now connects both picnic areas. All route checks passed.",
    );
    await userEvent.click(canvas.getByText("Stop reading"));
    await expect(reading.interrupt).toHaveBeenCalledOnce();
    useChats.setState({
      threads: {
        maps: { ...thread, busy: true },
        first: { ...thread, id: "first", completedTurn: "turn" },
        second: { ...thread, id: "second", completedTurn: "turn" },
        hidden: { ...thread, id: "hidden", sideChat: true, busy: true },
        asking: { ...thread, id: "asking", sideChat: true, waiting: true },
      },
    });
    request.mockClear();
    await userEvent.click(canvas.getByText("Read activity summary"));
    await expect(request).toHaveBeenCalledTimes(0);
    await waitFor(() =>
      expect(reading.speak).toHaveBeenLastCalledWith(
        "1 running. 1 awaiting input. 2 finished. Trail map. Needs attention. Trail map. Running.",
      ),
    );
    await expect(canvas.getByText("Stop reading")).toBeEnabled();
  },
});

export const WatchFailure = meta.story({
  render: () => <Phone origin={origin} forget={forget} companion={failing} />,
  play: async ({ canvas, userEvent }) => {
    failing.speak.mockRejectedValueOnce(new Error("Speaker diagnostics"));
    failing.share.mockRejectedValueOnce(new Error("Watch diagnostics"));
    await userEvent.click(canvas.getByLabelText("Thread options"));
    await userEvent.click(canvas.getByText("Read latest reply"));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Could not read aloud");
    await userEvent.click(await canvas.findByText("Read latest reply"));
    await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
    const toggle = canvas.getByRole("button", { name: /Watch and widgets/ });
    await userEvent.click(toggle);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not update watch access",
    );
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toBeEnabled();
    await userEvent.unhover(toggle);
    await expect(canvas.queryByText(/diagnostics/)).toBeNull();
  },
});

export const WatchUnavailable = meta.story({
  render: () => <Phone origin={origin} forget={forget} companion={offline} />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByLabelText("Thread options"));
    useChats.setState({ disconnected: true });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Reconnecting");
    await expect(canvas.getByRole("button", { name: "Mark as unread" })).toBeDisabled();
    await expect(canvas.getByText("Read latest reply")).toBeDisabled();
    await expect(canvas.getByText("Read activity summary")).toBeDisabled();
    await expect(canvas.getByRole("button", { name: /Watch and widgets/ })).toBeDisabled();
  },
});

export const PendingQueue = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  beforeEach() {
    const current = useChats.getState().chats.maps!;
    useChats.setState({
      threads: { maps: { ...thread, draft: "Follow the river.\n".repeat(12) } },
      chats: {
        maps: {
          ...current,
          status: "working",
          permissions: [
            {
              type: "permission",
              requestId: "write",
              title: "Write the route",
              detail: "route.md",
              options: [{ id: "allow", kind: "allow_once", name: "Allow once" }],
            },
          ],
          queue: [
            { id: "a", text: "Check distances" },
            { id: "b", text: "Add a legend" },
          ],
        },
      },
    });
  },
  play: async ({ canvas, canvasElement }) => {
    const queue = await canvas.findByRole("button", { name: "Queue message" });
    await expect(queue).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Stop" })).toBeNull();
    await expect(await canvas.findByText("river trail", { selector: "strong" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Allow once" })).toBeVisible();
    await expect(canvasElement.querySelector(".transcript-scroll")!.clientHeight).toBeGreaterThan(
      0,
    );
    await expect(queue.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
    for (const name of ["Check distances", "Add a legend"]) {
      const label = canvas.getByTitle(name);
      await expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    }
  },
});

export const AccountHeader = meta.story({
  beforeEach() {
    setThreadAccounts();
  },
  render: () => <Phone origin={origin} forget={forget} />,
  play: async ({ canvas, userEvent }) => {
    const label = { name: "Thread account" };
    const account = canvas.getByRole("group", label);
    await expect(account).toBeVisible();
    await expect(account).toHaveTextContent("Personal");
    // Let the lazy chat mount and autofocus before switching screens.
    await expect(await canvas.findByRole("textbox", { name: "Message" })).toHaveFocus();
    await userEvent.click(canvas.getByRole("button", { name: "Threads" }));
    await expect(canvas.queryByRole("group", label)).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Back to chat" }));
    await expect(canvas.getByRole("group", label)).toHaveTextContent("Personal");
    await expect(await canvas.findByText("river trail", { selector: "strong" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Threads" })).toHaveFocus();
  },
});

export const Conversation = meta.story({
  render: () => <Phone origin={origin} forget={forget} />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    const button = (name: string) => canvas.getByRole("button", { name });
    const reply = await canvas.findByText("river trail", { selector: "strong" });
    await expect(reply).toBeVisible();
    await expect(reply).toHaveStyle({ display: "inline" });
    const message = canvas.getByRole("textbox", { name: "Message" });
    await expect(message).toHaveAttribute("placeholder", "Ask anything…");
    await userEvent.type(message, "@map");
    await expect(query).not.toHaveBeenCalled();
    await expect(canvas.queryByRole("listbox")).toBeNull();
    for (const [prefix, kind] of [
      ["$", "skills"],
      ["/", "commands"],
    ] as const) {
      await userEvent.clear(message);
      await userEvent.type(message, prefix + "qwerty");
      await expect(await canvas.findByText("No matching " + kind)).toBeVisible();
      await userEvent.keyboard("{Enter}");
      await expect(request).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          action: expect.objectContaining({ type: "submit", text: prefix + "qwerty" }),
        }),
      );
      request.mockClear();
      await expect(message).toHaveValue(prefix + "qwerty");
      await expect(canvas.queryByRole("listbox")).toBeNull();
    }
    for (const command of ["/review", "$routes"]) {
      await userEvent.clear(message);
      await userEvent.type(message, command.slice(0, 3));
      await userEvent.click(await canvas.findByRole("option"));
      await expect(message).toHaveValue(command + " ");
    }
    await userEvent.clear(message);
    const picker = canvasElement.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(picker, new File(["map"], "route.txt", { type: "text/plain" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const upload = request.mock.calls[0]![0] as WorkspaceCommand;
    if (upload.type !== "thread" || upload.action.type !== "uploadChunk")
      throw new Error("Expected the file upload before attaching it");
    const { uploadId } = upload.action;
    await expect(uploadId).toBeTruthy();
    const target = { type: "thread", threadId: thread.id, handoffPosition: undefined };
    await expect(request).toHaveBeenNthCalledWith(1, {
      ...target,
      action: {
        type: "uploadChunk",
        uploadId,
        name: "route.txt",
        offset: 0,
        size: 3,
        data: "bWFw",
      },
    });
    const file = {
      name: "route.txt",
      mimeType: "text/plain",
      data: "",
      stored: { id: uploadId, size: 3 },
    };
    await expect(request).toHaveBeenNthCalledWith(2, {
      ...target,
      action: { type: "attachImages", expectedProvider: "codex", images: [file] },
    });
    const { chats } = useChats.getState();
    const chat = chats.maps!;
    const entry = { threadId: thread.id, time: thread.updated };
    const html = "<p>Route preview</p>";
    useChats.setState({
      chats: {
        maps: {
          ...chat,
          images: [{ ...file, id: "route" }],
          entries: [
            ...chat.entries,
            { ...entry, position: 3, type: "visual", title: "Map", html },
            {
              ...entry,
              position: 4,
              type: "agent",
              text: "[Map](map.txt) [Trails](https://trails.example)\n\n~~~html\n<p>Path</p>\n~~~",
            },
          ],
        },
      },
    });
    await expect(await canvas.findByText(html)).toBeVisible();
    await expect(await canvas.findByText("Trails")).toBeVisible();
    await expect(button("Remove attachment, route.txt")).toBeVisible();
    await expect(canvas.queryByRole("link")).toBeNull();
    await expect(canvasElement.querySelector("iframe")).toBeNull();
    await expect(canvasElement.querySelector(".code-block pre")).toHaveTextContent("<p>Path</p>");
    for (const name of ["Open in browser panel", "Show preview", "Run HTML"]) {
      await expect(canvas.queryByRole("button", { name })).toBeNull();
    }
    await userEvent.click(button("Attach"));
    const menu = within(await within(document.body).findByRole("menu"));
    await expect(menu.getByRole("menuitem", { name: /Stash/ })).toBeVisible();
    for (const name of ["Share files", "Reference a project file", "Prompt link"]) {
      await expect(menu.queryByRole("menuitem", { name })).toBeNull();
    }
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(document.body).queryByRole("menu")).toBeNull());
    useChats.setState({ chats });
    await waitFor(() => expect(canvas.queryByText(html)).toBeNull());
    // A background update must reach the thread list without redrawing the open chat.
    const title = fn(() => thread.title);
    const selected = {
      ...thread,
      get title() {
        return title();
      },
    };
    const { threads } = useChats.getState();
    flushSync(() => useChats.setState({ threads: { ...threads, maps: selected } }));
    await expect(title).toHaveBeenCalled();
    title.mockClear();
    const other = { ...thread, id: "bike", title: "Bike route", busy: true };
    flushSync(() => useChats.setState({ threads: { ...threads, maps: selected, bike: other } }));
    await expect(title).not.toHaveBeenCalled();
    await userEvent.click(button("Thread options"));
    await expect(canvas.queryByRole("button", { name: "Previous thread" })).toBeNull();
    await userEvent.click(button("Back to chat"));
    await userEvent.click(button("Threads"));
    await userEvent.click(canvas.getByRole("button", { name: /^Bike route/ }));
    useChats.setState({ selected: "bike", chats: { ...chats, bike: chats.maps! } });
    await expect(await canvas.findByRole("button", { name: "Thread options" })).toBeVisible();
    await userEvent.click(button("Thread options"));
    request.mockClear();
    await userEvent.click(button("Previous thread"));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "thread",
      threadId: "maps",
      action: { type: "selectThread" },
      handoffPosition: undefined,
    });
    useChats.setState({ selected: "maps", chats });
    await expect(await canvas.findByText("Trail map")).toBeVisible();
    await userEvent.click(button("Threads"));
    await expect(canvas.getByText("Bike route")).toBeVisible();
    await expect(canvas.queryByText("Winter route")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: /^Trail map/ }));
    await userEvent.click(button("Thread options"));
    await expect(canvas.queryByRole("button", { name: "Timeline" })).toBeNull();
    usePreferences.setState({ labThreadProfiler: true });
    await userEvent.click(await canvas.findByRole("button", { name: "Timeline" }));
    await expect(canvas.getByRole("region", { name: "Timeline" })).toBeVisible();
    usePreferences.setState({ labThreadProfiler: false });
    await expect(await canvas.findByRole("textbox", { name: "Message" })).toBeVisible();
    await expect(canvas.queryByRole("region", { name: "Timeline" })).toBeNull();
    await userEvent.click(button("Thread options"));
    await expect(canvas.queryByRole("button", { name: "Timeline" })).toBeNull();
    useChats.setState({
      chats: { maps: { ...chat, historyStart: 1, entries: chat.entries.slice(1) } },
    });
    request.mockClear();
    await userEvent.click(button("Share conversation"));
    await expect(canvas.getByRole("status", { name: "Conversation history" })).toHaveTextContent(
      "Loading earlier messages",
    );
    await userEvent.click(button("Back to chat"));
    await expect(
      await canvas.findByRole("button", { name: "Load earlier messages" }),
    ).toBeDisabled();
    await userEvent.click(button("Thread options"));
    const retry = button("Share conversation");
    await expect(retry).toBeDisabled();
    useChats.setState({ chats: { maps: chat } });
    await waitFor(() => expect(retry).toBeEnabled());
    await expect(share).not.toHaveBeenCalled();
    await userEvent.click(retry);
    await waitFor(() =>
      expect(share).toHaveBeenCalledExactlyOnceWith(
        "# Trail map\n\n## You\n\nCheck the new route.\n\n## Codex\n\nThe **river trail** now connects both picnic areas. All route checks passed.",
      ),
    );
    await expect(request).toHaveBeenCalledTimes(1);
    await userEvent.click(button("Disconnect this device"));
    await userEvent.click(button("Cancel"));
    await expect(forget).not.toHaveBeenCalled();
    await expect(canvas.getByRole("textbox", { name: "Message" })).toBeVisible();
  },
});
