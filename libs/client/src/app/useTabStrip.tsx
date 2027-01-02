import { useLayoutEffect, useRef, type HTMLAttributes, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { revealTab } from "../revealTab";
import { middleClickClose } from "../middleClickClose";
import { IconButton } from "./IconButton";

export function useTabStrip<T extends string | number>(
  tabs: readonly T[],
  active: T | undefined,
  labelFor: (id: T) => string,
  selectTab: (id: T) => void,
  closeTab: (id: T, via?: "middle") => void,
  closeProps: (id: T) => HTMLAttributes<HTMLDivElement>,
) {
  const strip = useRef<HTMLDivElement>(null);
  function focusTab(index: number) {
    strip.current?.querySelectorAll<HTMLElement>('[role="tab"]')[index]?.focus();
  }

  const tabOrder = JSON.stringify(tabs);
  useLayoutEffect(() => {
    const container = strip.current;
    const tab = container?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!tab || !container) return;
    return revealTab(container, tab, ".panel-tab");
  }, [active, tabOrder]);

  function tabProps(id: T, index: number) {
    return {
      className: "panel-tab",
      style: { gridColumn: index + 1 },
      role: "tab",
      title: labelFor(id),
      "aria-selected": id === active,
      tabIndex: id === active ? 0 : -1,
      ...middleClickClose(() => closeTab(id, "middle")),
      onClick: () => selectTab(id),
      onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
        if (e.key === "Delete") {
          e.preventDefault();
          closeTab(id);
          return;
        }
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const next = (index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        focusTab(next);
        selectTab(tabs[next]!);
      },
    };
  }
  const closeButtons = tabs.map((id, index) => (
    <div
      key={id}
      className="panel-tab-close"
      {...closeProps(id)}
      style={{ gridColumn: index + 1 }}
      {...middleClickClose(() => closeTab(id, "middle"))}
    >
      <IconButton icon={X} title={"Close " + labelFor(id) + " tab"} run={() => closeTab(id)} />
    </div>
  ));
  return { strip, tabProps, focusTab, closeButtons };
}
