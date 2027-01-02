import { CheckCircle, Folder, Inbox, Moon } from "lucide-react";
import type { ReactNode } from "react";

export type ThreadView = "snoozed" | "settled";

export function ThreadProject({ icon, scratch }: { icon?: string; scratch: boolean }) {
  return (
    <b className="thread-project" aria-hidden="true">
      {scratch ? <Inbox /> : icon || <Folder />}
    </b>
  );
}

export function ThreadViews({
  snoozed,
  settled,
  selected,
  toggle,
  children,
}: {
  snoozed: number;
  settled: number;
  selected?: string;
  toggle: (view: ThreadView) => void;
  children?: ReactNode;
}) {
  if (!snoozed && !settled && !children) return null;
  return (
    <div className="thread-views" role="group" aria-label="Thread views">
      {(
        [
          ["snoozed", "Snoozed", Moon, snoozed],
          ["settled", "Settled", CheckCircle, settled],
        ] as const
      ).map(
        ([key, title, Icon, count]) =>
          count > 0 && (
            <button
              key={key}
              className="archive-toggle"
              aria-label={title}
              aria-description={String(count)}
              title={title + " · " + count}
              aria-pressed={selected === key}
              onClick={() => toggle(key)}
            >
              <Icon aria-hidden="true" />
              <span>{title}</span>
              <small aria-hidden="true" data-count={count} />
            </button>
          ),
      )}
      {children}
    </div>
  );
}
