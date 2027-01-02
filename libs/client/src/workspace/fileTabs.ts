import { z } from "zod";
import { hostKey, perHost, type Host } from "../host/host.ts";

interface FileTab {
  path: string;
  line?: number;
}

// Never restore filter text or document contents. Reread the selected path through the host.
const relative = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !/[\\:\0]/.test(path) &&
      path.split("/").every((part) => part && part !== "." && part !== ".."),
  );
const locations = z.object({
  folder: z.union([z.literal(""), relative]),
  active: relative.optional(),
  tabs: z.array(z.object({ path: relative, top: z.number().nonnegative().optional() })).max(50),
});
interface FileSession {
  folder: string;
  filter: string;
  positions: Map<string, number>;
  tabs: FileTab[];
  active?: string;
}
export const fileSessions = perHost(() => new Map<string, FileSession>());

function storage(host: Host) {
  switch (host.platform.panelStorage) {
    case "local":
      return localStorage;
    case "session":
      return sessionStorage;
  }
}

export function restoreFiles(host: Host, root: string): FileSession | undefined {
  const saved = fileSessions(host).get(root);
  if (saved) return saved;
  try {
    const raw = storage(host)?.getItem(hostKey(host, "tuki.files." + root));
    if (!raw) return;
    const { tabs, folder, active } = locations.parse(JSON.parse(raw));
    const positions = new Map(tabs.map((t) => [t.path, t.top ?? 0]));
    if (positions.size !== tabs.length) return;
    return {
      folder,
      filter: "",
      tabs: tabs.map(({ path }) => ({ path })),
      active: active && positions.has(active) ? active : undefined,
      positions,
    };
  } catch {
    return;
  }
}

export function saveFiles(host: Host, root: string, session: FileSession) {
  fileSessions(host).set(root, session);
  try {
    const store = storage(host);
    if (!store) return;
    const key = hostKey(host, "tuki.files." + root);
    const { active, folder, positions } = session;
    const tabs = session.tabs.filter(({ path }) => relative.safeParse(path).success);
    const kept =
      tabs.length <= 50
        ? tabs
        : tabs.filter(({ path }, i) => path === active || i >= tabs.length - 49);
    if (!kept.length) return store.removeItem(key);
    store.setItem(
      key,
      JSON.stringify({
        folder: relative.safeParse(folder).success ? folder : "",
        active: kept.some((t) => t.path === active) ? active : undefined,
        tabs: kept.map(({ path }) => ({ path, top: positions.get(path) })),
      }),
    );
  } catch {
    // Keep this window usable if storage is blocked or full.
  }
}

export function fileLocation(reference: string): FileTab {
  if (!/^[a-z]:[\\/]/i.test(reference))
    reference = reference.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  if (reference === ".") return { path: "" };
  const target = reference.match(/^(.*?)(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/);
  return target?.[1]
    ? { path: target[1], line: Number(target[2] ?? target[3]) }
    : { path: reference };
}

export function openFile(tabs: FileTab[], path: string, line?: number) {
  const index = tabs.findIndex((tab) => tab.path === path);
  if (index < 0) return [...tabs, { path, line }];
  return line ? tabs.with(index, { path, line }) : tabs;
}

export function closeFile(tabs: FileTab[], path: string) {
  const index = tabs.findIndex((tab) => tab.path === path);
  const remaining = tabs.filter((tab) => tab.path !== path);
  return { remaining, next: remaining[index] ?? remaining.at(-1) };
}
