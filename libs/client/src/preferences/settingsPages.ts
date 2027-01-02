export const settingsPages = {
  general: "General",
  shortcuts: "Keyboard shortcuts",
  threads: "Threads",
  labels: "Labels",
  chat: "Chat & dictation",
  projects: "Projects",
  providers: "Providers & accounts",
  permissions: "Permissions",
  sharing: "Context sharing",
  devices: "Clients",
  backups: "Backups & reset",
  updates: "Updates",
  lab: "Lab",
} as const;
export type SettingsPage = keyof typeof settingsPages;

export function settingsPage(href: string): SettingsPage | undefined {
  const slug = href.slice("#settings/".length);
  if (!href.startsWith("#settings/") || !Object.hasOwn(settingsPages, slug)) return;
  return slug as SettingsPage;
}

// Old replies and notices use menu paths. Keep the original text for search and export.
const destinations = new Map<string, SettingsPage>();
for (const [id, title] of Object.entries(settingsPages)) {
  destinations.set(title.toLowerCase(), id as SettingsPage);
}
const aliases: Partial<Record<SettingsPage, string[]>> = {
  general: ["appearance", "notifications", "links"],
  chat: ["chat", "composer", "dictation"],
  providers: ["agent providers", "providers"],
  threads: [
    "new threads",
    "default model",
    "default provider",
    "effort",
    "approval mode",
    "account access",
    "checkout",
    "worktrees",
    "branch prefix",
    "submodules",
  ],
  permissions: ["agent access"],
  devices: ["connected devices", "linked hosts", "phone access", "devices"],
  backups: ["backup and restore", "backups", "backup"],
  sharing: ["context unifier"],
};
for (const [id, names] of Object.entries(aliases)) {
  for (const name of names) destinations.set(name, id as SettingsPage);
}
const pathPattern = new RegExp(
  String.raw`\bsettings\s*(?:->|→|>|›)\s*(${[...destinations.keys()].join("|")})\b`,
  "gi",
);
export function* settingsPaths(text: string) {
  for (const match of text.matchAll(pathPattern)) {
    const page = destinations.get(match[1]!.toLowerCase());
    if (page) yield { index: match.index, text: match[0], page };
  }
}
