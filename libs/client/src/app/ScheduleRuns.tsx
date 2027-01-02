import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Thread } from "../model/model";

export function ScheduleRuns({
  title,
  runs,
  project,
  renderRun,
}: {
  title: string;
  runs: Thread[];
  project: ReactNode;
  renderRun: (thread: Thread) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div>
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <Chevron aria-hidden="true" />
        <span>
          <strong dir="auto">{title}</strong>
          <small>
            <bdi>{project}</bdi> · {runs.length} runs{runs.some((t) => t.busy) && " · Working"}
            {runs.some((t) => t.unread) && " · Unread"}
          </small>
        </span>
      </button>
      {open && runs.map((t) => renderRun(t))}
    </div>
  );
}
