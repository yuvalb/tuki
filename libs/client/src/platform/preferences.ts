import { z } from "zod";
import type { HomePlacement } from "@tuki/protocol";
import { isHomeSection } from "../model/home.ts";
import { connection } from "./session.ts";

const provider = connection.shape.provider;
const agentDefault = z.object({ provider, value: z.string() });
const threadDefaults = z.object({
  effort: agentDefault.optional(),
  approvals: agentDefault.optional(),
  checkout: z.enum(["current", "worktree"]).optional(),
  branchPrefix: z.string().optional(),
  submodules: z.boolean().optional(),
  worktreeFolder: z.string().optional(),
});
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/);
const palette = z.object({
  appearance: z.enum(["light", "dark"]),
  colors: z.object({
    accent: color,
    background: color.optional(),
    foreground: color.optional(),
    surface: color.optional(),
    raised: color.optional(),
    hover: color.optional(),
    muted: color.optional(),
    border: color.optional(),
    orange: color.optional(),
    lime: color.optional(),
  }),
});
const promptSuggestions = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("off") }),
  z.object({ mode: z.literal("agent") }),
  z.object({ mode: z.literal("model"), provider, model: z.string().min(1).max(200) }),
]);
export type Palette = z.infer<typeof palette>;
const themeId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const iconColor = z.enum([
  "default",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
]);
const pinnedPhrase = z.object({
  id: z.string(),
  revision: z.string(),
  content: z.object({
    slot: z.int().min(1).max(9),
    text: z.string().min(1),
    icon: z.string().catch("message-square"),
    color: iconColor.catch("default"),
  }),
});
const settings = z.object({
  fontSize: z.int().min(12).max(22).catch(14),
  autoResume: z.boolean().catch(true),
  settleIdleDays: z.int().min(0).max(3650).catch(0),
  settleClosedPulls: z.boolean().catch(false),
  labWorkflows: z.boolean().catch(false),
  labScheduledTasks: z.boolean().catch(false),
  labContexts: z.boolean().catch(false),
  labThreadProfiler: z.boolean().catch(false),
  labPinnedPhrases: z.boolean().catch(false),
  labHome: z.boolean().catch(false),
  homeLayout: z
    .array(z.object({ section: z.string(), hidden: z.boolean() }))
    .catch([])
    .transform((rows) => rows.filter((row): row is HomePlacement => isHomeSection(row.section))),
  openLinksExternally: z.boolean().catch(false),
  defaultBrowserAccess: z.boolean().default(true).catch(false),
  agentMessages: z.enum(["off", "onRequest", "automatic"]).default("onRequest").catch("off"),
  defaultWorkspaceTools: z.boolean().default(true).catch(false),
  sendKey: z.enum(["enter", "mod-enter"]).catch("enter"),
  steerWhileBusy: z.boolean().catch(false),
  promptSuggestions: promptSuggestions.catch({ mode: "agent" }),
  gitSuggestions: promptSuggestions.catch({ mode: "agent" }),
  provider: provider.catch("claude"),
  defaultModel: z.string().catch(""),
  accessDefaults: z
    .record(
      z.string(),
      z.object({
        revision: z.string(),
        value: z.string(),
        installation: z.string().nullable(),
      }),
    )
    .catch({}),
  threadDefaults: z.record(z.string(), threadDefaults).catch({}),
  modelOverrides: z.record(z.string(), z.string()).catch({}),
  overrides: z.record(z.string(), provider).catch({}),
});

const shared = settings.extend({
  agentChanges: z
    .array(
      z.object({
        id: z.string(),
        threadId: z.string(),
        provider,
        field: z.enum(["fontSize", "sendKey", "theme", "provider"]),
        before: z.union([z.number(), z.string()]),
        after: z.union([z.number(), z.string()]),
      }),
    )
    .catch([]),
  trackedRepositories: z
    .record(z.string(), z.array(z.object({ id: z.string(), path: z.string() })))
    .catch({}),
  removedProjects: z.array(z.string()).catch([]),
  projectTitles: z.record(z.string(), z.string().min(1).max(200)).catch({}),
  projectAppearances: z
    .record(
      z.string(),
      z.object({
        suggestedIcon: z.string(),
        suggestedColor: iconColor,
        icon: z.string().optional(),
        color: iconColor.optional(),
      }),
    )
    .catch({}),
  projectIcons: z.record(z.string(), z.string().min(1).max(8)).catch({}),
  pinnedPhrases: z.array(pinnedPhrase).catch([]),
});

const currentTheme = "tuki";
export function defaultSettings() {
  return { ...settings.parse({}), theme: currentTheme };
}

function preferences(defaultTheme: string) {
  const builtIn = [defaultTheme, "light", "system"];
  const customId = themeId.refine((id) => !builtIn.includes(id) && id !== "laser");
  return shared
    .extend({
      theme: themeId.catch(defaultTheme),
      customThemes: z.record(customId, palette).catch({}),
    })
    .transform((prefs) => {
      if (!builtIn.includes(prefs.theme) && !Object.hasOwn(prefs.customThemes, prefs.theme)) {
        prefs.theme = defaultTheme;
      }
      return prefs;
    });
}

export const schema = preferences(currentTheme);
// Preserve custom palettes named tuki until the server migrates the old desktop profile.
export const legacyPreferences = preferences("laser");
export type Preferences = z.infer<typeof schema>;
