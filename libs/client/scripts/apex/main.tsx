import { createRoot } from "react-dom/client";
import { App } from "../../src/app/App";
import { chat, entry, thread, setupWorkspace } from "../../.storybook/workspace";
import { useChats } from "../../src/chat/store";
import type { Thread } from "../../src/model/model";
import { setInstalled } from "../../src/agents/agents";
import { localHost } from "../../src/host/host";
import { pinBookmarks } from "./bookmarks";
import "../../src/style.css";

setupWorkspace();
await pinBookmarks();
setInstalled(
  localHost,
  Object.entries({ swiftfin: "Swiftfin", "emberline-io": "Emberline", tidewing: "Tidewing" }).map(
    ([key, name]) => ({ id: "registry-" + key, name, version: "1", enabled: true }),
  ),
  [],
);
const projects = ["Apex Lab", "Orbital Studio", "Echo Synth", "Neon Arcade", "Drone Fleet"].map(
  (n) => "X:/studio/" + n,
);
const threads: Record<string, Thread> = {};
const add = (n: number, id: string, title: string, min: number, extra: Partial<Thread> = {}) =>
  (threads[id] = {
    ...thread,
    provider: "registry-swiftfin",
    id,
    workspace: projects[n]!,
    sessionId: "s-" + id,
    title,
    updated: Date.now() - min * 60000,
    ...extra,
  });
add(0, "ship", "Race weekend", 70, { pinned: true });
add(0, "demo", "Find the fastest setup", 1, {
  draft: "Test both in the rain before we pick a setup.",
});
add(0, "sim", "Run both setups", 9, { parentId: "demo", provider: "registry-emberline-io" });
add(0, "data", "Compare telemetry", 5, { parentId: "demo", provider: "registry-swiftfin" });
add(0, "test", "Check tire wear", 2, {
  parentId: "demo",
  busy: true,
  provider: "registry-tidewing",
});
add(0, "line", "Ghost lap replay", 178, { provider: "registry-tidewing" });
add(1, "launch", "Launch window finder", 180, { provider: "registry-emberline-io" });
add(1, "moon", "Render lunar terrain", 1470, { provider: "registry-swiftfin", unread: true });
add(2, "wave", "Design a new oscillator", 5054);
add(3, "race", "Drift physics", 7550);
add(4, "drones", "Formation editor", 20160);
const topics = [
  "Time trials",
  "Tune suspension",
  "Adjust tire model",
  "Replay camera",
  "Race strategy",
  "Surface grip",
  "Damage model",
  "Build track editor",
];
for (let i = 0; i < 247; i++)
  add(
    i % 5,
    "older" + i,
    topics[i % topics.length] + " · " + (1 + Math.floor(i / 8)),
    (i + 3) * 2090,
    i < 5
      ? { organization: { type: "snoozed", until: Date.now() + 86400000 } }
      : i < 161
        ? { organization: { type: "settled" } }
        : { archived: true },
  );
localHost.preferences.setState({
  fontSize: 16,
  labHome: true,
  labContexts: true,
  labWorkflows: true,
  labScheduledTasks: true,
  labThreadProfiler: true,
  projectIcons: Object.fromEntries(projects.map((p, i) => [p, ["🏁", "🪐", "🎹", "🕹️", "🛸"][i]!])),
});

const html = await (await fetch("/lap.html")).text();
useChats.setState({
  projects,
  selected: thread.id,
  threads,
  chats: {
    demo: {
      ...chat,
      providers: undefined,
      liveChildren: [],
      workspaceTools: { enabled: true, revision: "live" },
      entries: [
        {
          ...entry,
          type: "user",
          messageId: "a",
          text: "Have the agents compare both setups. Where do we gain time?",
        },
        {
          ...entry,
          position: 2,
          type: "agent",
          text: "**Setup B is 0.52 s faster.** It carries 18 km/h more speed through Turn 7.",
        },
        { ...entry, position: 3, type: "visual", title: "Lap comparison · Kestrel Circuit", html },
      ],
      options: [{ ...chat.options[0]!, choices: [{ id: "meadow", name: "Swiftfin 3" }] }],
    },
  },
});
createRoot(document.getElementById("root")!).render(<App />);
