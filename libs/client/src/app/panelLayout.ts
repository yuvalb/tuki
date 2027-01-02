import { z } from "zod";

export type Dock = "right" | "bottom";
const group = z.object({
  tabs: z.array(z.string()).transform((tabs) => [...new Set(tabs)]),
  active: z.string().optional(),
  previousTool: z.string().optional(),
});
type TabGroup = z.infer<typeof group>;
// Keep the original right-hand fields so existing windows can read them.
const schema = group.extend({
  bottom: group.optional(),
  foreground: z.literal("bottom").optional(),
});
// A symbol survives layout edits but cannot be saved or restored by JSON.
const terminalOpened = Symbol("terminal opened in this viewer");
export type Layout = z.infer<typeof schema> & { [terminalOpened]?: true };
export const empty: Layout = { tabs: [] };

export function groups(layout: Layout): Record<Dock, TabGroup> {
  return {
    right: {
      tabs: layout.tabs,
      active: layout.active,
      ...(layout.previousTool && { previousTool: layout.previousTool }),
    },
    bottom: layout.bottom ?? empty,
  };
}

export function location(layout: Layout, id: string): Dock {
  return layout.bottom?.tabs.includes(id) ? "bottom" : "right";
}

function pack(
  previous: Layout,
  { right, bottom }: Record<Dock, TabGroup>,
  foreground: Dock | undefined = previous.foreground,
): Layout {
  const next: Layout = bottom.tabs.length
    ? { ...right, bottom, foreground: foreground === "bottom" ? foreground : undefined }
    : right;
  if (
    previous[terminalOpened] &&
    (right.tabs.includes("terminal") || bottom.tabs.includes("terminal"))
  )
    next[terminalOpened] = true;
  return next;
}

export function filterLayout(
  layout: Layout,
  keep: (id: string) => boolean,
  opening?: { pending: string; previous: string },
) {
  function filter(group: TabGroup, bottom = false) {
    const tabs = group.tabs.filter((id) => keep(id) && !(bottom && layout.tabs.includes(id)));
    // Keep the panel mounted while the acknowledged tab is missing from the list.
    // Only the displayed selection changes. The saved layout still targets the new tab.
    let active = group.active;
    if (opening && active === opening.pending && !tabs.includes(active)) active = opening.previous;
    return {
      tabs,
      active: active && tabs.includes(active) ? active : undefined,
      ...(group.previousTool &&
        tabs.includes(group.previousTool) && { previousTool: group.previousTool }),
    };
  }
  return pack(layout, { right: filter(layout), bottom: filter(layout.bottom ?? empty, true) });
}

// "browser" is an empty address draft or a saved launch position. Live pages
// keep their opaque IDs only for this viewer session.
export const pageKey = (id: string) => "page:" + id;
export const isPage = (id?: string) => id === "browser" || !!id?.startsWith("page:");

function select(panes: Record<Dock, TabGroup>, dock: Dock, id: string, tabs: string[]) {
  const group = panes[dock];
  panes[dock] = { tabs, active: id };
  if (!isPage(id)) return;
  const previous = isPage(group.active) ? group.previousTool : group.active;
  if (previous && tabs.includes(previous)) panes[dock].previousTool = previous;
  // Electron and the streamed client each have a single visible page slot.
  const other = dock === "right" ? "bottom" : "right";
  const sibling = panes[other];
  if (isPage(sibling.active)) {
    const fallback = sibling.previousTool;
    panes[other] = {
      tabs: sibling.tabs,
      active:
        fallback && sibling.tabs.includes(fallback) && !isPage(fallback) ? fallback : undefined,
    };
  }
}

export function openTab(layout: Layout, id?: string, preferred?: Dock): Layout {
  const panes = groups(layout);
  if (!id) {
    panes.right.active = undefined;
    panes.bottom = { tabs: panes.bottom.tabs };
    return pack(layout, panes, "right");
  }
  // A new page may already be listed when its create reply arrives.
  if (
    preferred &&
    isPage(id) &&
    location(layout, id) !== preferred &&
    (layout.tabs.includes(id) || layout.bottom?.tabs.includes(id))
  )
    return moveTab(layout, id, preferred);
  const target =
    layout.tabs.includes(id) || layout.bottom?.tabs.includes(id)
      ? location(layout, id)
      : (preferred ?? (isPage(id) && isPage(panes.bottom.active) ? "bottom" : "right"));
  const { tabs } = panes[target];
  select(panes, target, id, tabs.includes(id) ? tabs : [...tabs, id]);
  const next = pack(layout, panes, target);
  if (id === "terminal") next[terminalOpened] = true;
  return next;
}

export function dismissGroup(layout: Layout, dock: Dock) {
  const panes = groups(layout);
  panes[dock] = { tabs: panes[dock].tabs };
  return pack(layout, panes, dock === "bottom" ? "right" : "bottom");
}

export function removeTab(
  layout: Layout,
  id: string,
  allow: (tab: string) => boolean = () => true,
): Layout {
  const panes = groups(layout);
  const dock = location(layout, id);
  const group = panes[dock];
  const index = group.tabs.indexOf(id);
  if (index < 0) return layout;
  const tabs = group.tabs.filter((tab) => tab !== id);
  const sibling = panes[dock === "right" ? "bottom" : "right"];
  const eligible = (tab: string) =>
    allow(tab) &&
    (tab !== "terminal" || !!layout[terminalOpened]) &&
    (!isPage(tab) || !isPage(sibling.active));
  const active =
    group.active === id
      ? (tabs.slice(index).find(eligible) ?? tabs.slice(0, index).findLast(eligible))
      : group.active;
  panes[dock] = { ...group, tabs, active };
  if (active && group.active === id) select(panes, dock, active, tabs);
  return pack(layout, panes);
}

export function moveTab(layout: Layout, id: string, to: Dock, before?: string): Layout {
  const from = location(layout, id);
  if (!groups(layout)[from].tabs.includes(id) || id === before) return layout;
  const panes = groups(from === to ? layout : removeTab(layout, id));
  const tabs = panes[to].tabs.filter((tab) => tab !== id);
  const at = before === undefined ? tabs.length : tabs.indexOf(before);
  if (at < 0) return layout;
  tabs.splice(at, 0, id);
  const activate = id !== "terminal" || layout[terminalOpened];
  if (activate) select(panes, to, id, tabs);
  else panes[to] = { ...panes[to], tabs };
  return pack(layout, panes, activate ? to : layout.foreground);
}

// Merge shared pages into this window's order. A background update must
// never open a hidden panel, select an agent page or replace a draft.
export function syncPages(
  layout: Layout,
  pages: readonly { id: string; agentOwned?: boolean }[],
  opener?: string,
) {
  const ids = [...layout.tabs, ...(layout.bottom?.tabs ?? [])].filter(isPage);
  if (!ids.length) return layout;
  const live = new Map(pages.map((page) => [pageKey(page.id), page]));
  const missing = [...live.keys()].filter((id) => !ids.includes(id));
  let next = layout;
  if (missing.length) {
    const panes = groups(layout);
    const dock = location(
      layout,
      ids.find((id) => panes.right.active === id || panes.bottom.active === id) ?? ids[0]!,
    );
    const group = panes[dock];
    panes[dock] = { ...group, tabs: [...group.tabs, ...missing] };
    next = pack(layout, panes);
  }
  for (const id of ids) {
    if (id === "browser" || live.has(id)) continue;
    const dock = location(next, id);
    const active = groups(next)[dock].active === id;
    next = removeTab(
      next,
      id,
      (tab) => !isPage(tab) || tab === "browser" || live.get(tab)?.agentOwned === false,
    );
    if (active && opener && live.has(pageKey(opener)) && !live.get(pageKey(opener))?.agentOwned)
      next = openTab(next, pageKey(opener));
  }
  return next;
}

// Only inert tools can reopen from disk. A terminal's position is a preference,
// never permission to start a shell or replay input.
export function desktopLayouts(layouts: Record<string, Layout>, selected?: string) {
  const saved = Object.entries(layouts).flatMap(([id, layout]) => {
    const panes = groups(layout);
    const pages = [...layout.tabs, ...(layout.bottom?.tabs ?? [])].filter(isPage);
    const savedPage =
      pages.find((id) => id === layout.active || id === layout.bottom?.active) ?? pages[0];
    for (const dock of ["right", "bottom"] as const) {
      const group = panes[dock];
      panes[dock] = {
        tabs: group.tabs
          .filter((id) => !isPage(id) || id === savedPage)
          .map((id) => (id === savedPage ? "browser" : id)),
        active: group.active && group.active === savedPage ? "browser" : group.active,
      };
    }
    const safe = filterLayout(
      pack(layout, panes),
      (tab) =>
        ["files", "changes", "browser", "details"].includes(tab) ||
        (tab === "terminal" && location(layout, tab) === "bottom"),
    );
    if (safe.bottom?.active === "terminal") safe.bottom.active = undefined;
    return safe.tabs.length || safe.bottom ? [[id, safe] as const] : [];
  });
  const current = saved.findIndex(([id]) => id === selected);
  if (current >= 0) saved.push(...saved.splice(current, 1));
  return Object.fromEntries(saved.slice(-100));
}

export function readLayouts(raw: string): Record<string, Layout> {
  const layouts = z.record(z.string(), schema.catch(empty)).parse(JSON.parse(raw));
  for (const [key, layout] of Object.entries(layouts)) {
    const safe = filterLayout(layout, () => true);
    if (safe.previousTool === "terminal") delete safe.previousTool;
    if (safe.bottom?.previousTool === "terminal") delete safe.bottom.previousTool;
    if (safe.active === "terminal") safe.active = undefined;
    if (safe.bottom?.active === "terminal") safe.bottom.active = undefined;
    layouts[key] = safe;
  }
  return layouts;
}
