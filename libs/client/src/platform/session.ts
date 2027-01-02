import { z } from "zod";
import type { ServerMessage, ClientMessage, ConfigChoice } from "@tuki/protocol";

export type AccountRequest = Extract<ClientMessage, { type: "account" | "answer" }>;
export type Account = Omit<Extract<ServerMessage, { type: "account" }>, "terminals"> & {
  terminals: ConfigChoice[];
};

export const providerId = z
  .string()
  .regex(/^(claude|codex|registry-[a-z0-9][a-z0-9-]{0,79})(~[0-9a-f]{8})?$/);
/** The installed agent behind a provider ID. Extra accounts add `~` and a key. */
export function agentOf(provider: string) {
  return provider.split("~")[0]!;
}
export interface InstalledAgent {
  id: string;
  revision?: string;
  installId?: string | null;
  inUse?: boolean;
  name: string;
  version: string;
  enabled: boolean;
  /** Present when the agent can keep several sign-ins. `id` is the agent's own ID for its first. */
  account?: AgentAccount;
}
export interface AgentAccount {
  preview?: boolean;
  unavailable?: boolean;
  layout?: "xdg" | "gemini";
  agent: string;
  agentName: string;
  name: string;
  /** Null until the agent's first account gets a name. */
  revision: string | null;
}
export interface RegistryEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  source?: string;
  kind: string;
}

export const connection = z.object({
  id: z.uuid(),
  workspace: z.string().min(1),
  sessionId: z.string().max(1024).optional(),
  provider: providerId,
  browserAccess: z.boolean(),
});

export type Connection = z.infer<typeof connection>;
export type Provider = Connection["provider"];
export interface Visual {
  title: string;
  html: string;
}

export type { ProjectList } from "@tuki/protocol";
