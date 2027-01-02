import * as Menu from "@radix-ui/react-dropdown-menu";
import type { AgentAccountStatus } from "@tuki/protocol";
import { Check, Ellipsis, Plus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { AgentAccount, InstalledAgent } from "../platform/session";
import { AgentIcon } from "../agents/AgentIcon";
import { signInStatus, type AgentGroup } from "../agents/agents";
import { AddAccount, RenameAccount, RemoveAccount } from "./AccountDialogs";
import { useHost } from "../host/host";

type AccountRow = InstalledAgent & { account: AgentAccount };

function useAutomaticUpdates(installId?: string | null) {
  const host = useHost();
  const [enabled, setEnabled] = useState<boolean | null>();
  const automatic = host.platform.agents.automatic;
  useEffect(() => {
    if (!installId) return;
    let current = true;
    automatic?.(installId).then(
      (value) => current && setEnabled(value),
      () => current && setEnabled(null),
    );
    return () => {
      current = false;
    };
  }, [automatic, installId]);
  return {
    enabled: installId && automatic ? enabled : null,
    toggle: async () => setEnabled(await automatic!(installId!, !enabled)),
  };
}

function Account({
  row,
  status,
  removable,
  desktop,
  onAccount,
}: {
  row: AccountRow;
  status?: AgentAccountStatus;
  removable: boolean;
  desktop: boolean;
  onAccount: () => void;
}) {
  const [dialog, setDialog] = useState<"rename" | "remove">();
  const { signedOut, text } = signInStatus(status?.state);
  const { name } = row.account;
  return (
    <li>
      <div>
        <div className="agent-summary">
          <strong dir="auto">{name}</strong>
          <small className={signedOut ? "agent-warning" : undefined}>{text}</small>
        </div>
        {status?.quota.slice(0, 2).map((line) => (
          <small key={line}>{line.replaceAll(" / ", " · ")}</small>
        ))}
        {status?.sameAs && (
          <small className="agent-warning">
            Same sign-in as {status.sameAs}. An API key set on this computer can cause this.
          </small>
        )}
      </div>
      <div className="agent-actions">
        {row.enabled && signedOut && (
          <button className="primary-btn" aria-label={"Sign in to " + name} onClick={onAccount}>
            Sign in
          </button>
        )}
        {!desktop && row.enabled && !signedOut && (
          <button className="text-action" aria-label={"Manage " + name} onClick={onAccount}>
            Manage
          </button>
        )}
        {desktop && (
          <Menu.Root modal={false}>
            <Menu.Trigger className="text-action" aria-label={"Manage " + name}>
              Manage
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content className="popup" align="end" sideOffset={6}>
                {row.enabled && !signedOut && (
                  <Menu.Item onSelect={onAccount}>Sign-in and usage</Menu.Item>
                )}

                <Menu.Item onSelect={() => setDialog("rename")}>Rename</Menu.Item>
                {removable && (
                  <Menu.Item disabled={row.inUse} onSelect={() => setDialog("remove")}>
                    {row.inUse ? "Disconnect to remove" : "Remove account"}
                  </Menu.Item>
                )}
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        )}
      </div>
      {dialog === "rename" && (
        <RenameAccount account={row} status={status} close={() => setDialog(undefined)} />
      )}
      {dialog === "remove" && (
        <RemoveAccount account={row} status={status} close={() => setDialog(undefined)} />
      )}
    </li>
  );
}

export function AgentCard({
  group: { agent, accounts },
  statuses,
  update,
  desktop,
  busy,
  feedback,
  run,
  onUpdate,
  onToggle,
  onRemove,
  onAccount,
}: {
  group: AgentGroup;
  statuses: AgentAccountStatus[];
  update?: string;
  desktop: boolean;
  busy: boolean;
  feedback: ReactNode;
  run: (label: string, work: () => Promise<void>) => Promise<void>;
  onUpdate: () => void;
  onToggle: () => void;
  onRemove: () => void;
  onAccount: (id: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const automatic = useAutomaticUpdates(desktop ? agent.installId : undefined);
  const local = !agent.installId && !agent.id.startsWith("registry-");
  const name = agent.account?.agentName ?? agent.name;
  const editable = desktop && agent.revision;
  return (
    <section className="agent-card" aria-label={name}>
      <div className="agent-head">
        <div>
          <div className="agent-summary">
            <strong>
              <AgentIcon provider={agent.id} /> {name}
            </strong>
            <small>
              {agent.version}
              {!agent.enabled && " · Disabled"}
              {automatic.enabled && " · Updates automatically"}
              {update && <span className="agent-warning"> · {update} available</span>}
            </small>
          </div>
          {!agent.account && agent.enabled && (
            <small>Tuki can’t keep separate accounts for this agent.</small>
          )}
          {feedback}
        </div>
        <div className="agent-actions">
          {agent.account && !agent.account.unavailable && agent.enabled && desktop && (
            <button className="text-action" disabled={busy} onClick={() => setAdding(true)}>
              <Plus /> {agent.account.preview ? "Add account (preview)" : "Add account"}
            </button>
          )}
          {update && editable && (
            <button className="soft-btn" disabled={busy || agent.inUse} onClick={onUpdate}>
              Update
            </button>
          )}
          {!agent.account && agent.enabled && (
            <button className="text-action" onClick={() => onAccount(agent.id)}>
              Account
            </button>
          )}
          {agent.revision && !agent.enabled && (
            <button className="soft-btn" disabled={busy} onClick={onToggle}>
              Enable
            </button>
          )}
          {agent.revision && (agent.enabled || desktop) && (
            <Menu.Root modal={false}>
              <Menu.Trigger className="icon" aria-label={name + " options"}>
                <Ellipsis />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content className="popup" align="end" sideOffset={6}>
                  {desktop &&
                    !local &&
                    (automatic.enabled === null ? (
                      <small>Review each update manually.</small>
                    ) : (
                      <Menu.CheckboxItem
                        checked={!!automatic.enabled}
                        disabled={busy || automatic.enabled === undefined}
                        onSelect={() => void run("Saving…", automatic.toggle)}
                      >
                        Automatic updates
                        <Menu.ItemIndicator>
                          <Check />
                        </Menu.ItemIndicator>
                      </Menu.CheckboxItem>
                    ))}
                  {agent.enabled && (
                    <Menu.Item disabled={busy} onSelect={onToggle}>
                      Disable
                    </Menu.Item>
                  )}
                  {editable && (
                    <Menu.Item disabled={busy || agent.inUse} onSelect={onRemove}>
                      {local ? "Remove" : "Uninstall"}
                    </Menu.Item>
                  )}
                  {editable && agent.inUse && (
                    <small>
                      Disconnect its threads to {local ? "remove it" : "update or uninstall it"}.
                    </small>
                  )}
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          )}
        </div>
      </div>
      {accounts.length > 0 && (
        <ul aria-label={name + " accounts"}>
          {accounts.map((row) => (
            <Account
              key={row.id + ":" + row.account?.revision}
              row={row as AccountRow}
              status={statuses.find((status) => status.id === row.id)}
              removable={row.id !== agent.id}
              desktop={desktop}
              onAccount={() => onAccount(row.id)}
            />
          ))}
        </ul>
      )}
      {agent.account?.unavailable && (
        <small className="agent-warning">
          This agent’s current version or settings can’t run added accounts. Rename or remove them
          in the desktop app.
        </small>
      )}
      {adding && agent.account && !agent.account.unavailable && (
        <AddAccount
          agent={agent.account}
          close={() => setAdding(false)}
          onAdded={(id) => {
            setAdding(false);
            onAccount(id);
          }}
        />
      )}
    </section>
  );
}
