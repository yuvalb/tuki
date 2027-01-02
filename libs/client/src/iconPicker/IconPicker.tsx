import * as Popover from "@radix-ui/react-popover";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Search } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { IconColor } from "@tuki/protocol";
import { AppIcon, loadIcons, suggestedIcons } from "./AppIcon";
import { iconLabel, iconRows, moveRow, searchIcons, type Catalog } from "./search";

const COLUMNS = 9;
const colors: Record<IconColor, string> = {
  default: "Default",
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  teal: "Teal",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
};

const recentKey = "tuki.recentIcons";
function recentIcons(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    if (Array.isArray(saved))
      return saved.filter((name) => typeof name === "string").slice(0, COLUMNS);
  } catch {
    /* Storage may be unavailable in a private window. */
  }
  return [];
}
function remember(name: string) {
  const recent = [name, ...recentIcons().filter((other) => other !== name)].slice(0, COLUMNS);
  try {
    localStorage.setItem(recentKey, JSON.stringify(recent));
  } catch {
    /* Storage may be unavailable in a private window. */
  }
}

type Props = {
  disabled?: boolean;
  project?: {
    label: string;
    preview: ReactNode;
    autoIcon: boolean;
    autoColor: boolean;
    resetIcon: () => void;
    resetColor: () => void;
  };
  icon: string;
  color: IconColor;
  onIcon: (icon: string) => void;
  onColor: (color: IconColor) => void;
};

function Picker({ icon, color, onIcon, onColor, project }: Props) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState<Catalog>();
  const [failed, setFailed] = useState(false);
  const [recent] = useState(recentIcons);
  // Typing highlights the first result. Arrow keys then move through the grid.
  const [active, setActive] = useState<number>();
  const [moving, setMoving] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    Promise.all([import("./catalog.json"), loadIcons()]).then(
      ([module]) => setCatalog(module.default),
      () => setFailed(true),
    );
  }, []);
  useEffect(load, [load]);
  // Keep cell positions stable while a project picker stays open across selections.
  const [initialProjectIcon] = useState(project ? icon : undefined);
  const searching = !!query.trim();
  const { rows, icons } = useMemo(() => {
    // Suggested icons are not search results. Enter must wait for a match.
    if (searching)
      return iconRows(catalog ? [["Results", searchIcons(catalog, query)]] : [], COLUMNS);
    return iconRows(
      [
        ["Recent", recent],
        [
          "Suggested",
          initialProjectIcon
            ? [
                ...new Set([
                  initialProjectIcon,
                  "folder",
                  "sprout",
                  "plane",
                  "wallet",
                  "headphones",
                  "palette",
                  "cloud-rain",
                  ...suggestedIcons,
                ]),
              ]
            : suggestedIcons,
        ],
        ...(catalog?.categories ?? []).map(([title, names]): [string, string[]] => [
          title!,
          names!.split(" "),
        ]),
      ],
      COLUMNS,
    );
  }, [catalog, query, recent, searching, initialProjectIcon]);
  const scroll = useRef<HTMLDivElement>(null);
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: (row) => ("title" in rows[row]! ? 26 : 36),
    overscan: 3,
  });
  const highlighted = active !== undefined && active < icons.length ? active : undefined;
  function search(value: string) {
    setQuery(value);
    setActive(value.trim() ? 0 : undefined);
    setMoving(false);
    scroll.current?.scrollTo(0, 0);
  }
  function choose(name: string) {
    remember(name);
    onIcon(name);
  }
  function move(next: number) {
    const index = (next + icons.length) % icons.length;
    setActive(index);
    setMoving(true);
    const row = rows.findIndex((row) => "icons" in row && index < row.start + row.icons.length);
    list.scrollToIndex(row === 1 ? 0 : row);
  }
  function key(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const { key } = event;
    if (key === "Enter") {
      // This input belongs to a portal. Its Enter must never submit the form behind it.
      event.preventDefault();
      if (highlighted !== undefined) choose(icons[highlighted]!);
    } else if (!icons.length) return;
    else if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      if (highlighted === undefined) move(key === "ArrowDown" ? 0 : -1);
      else move(moveRow(rows, highlighted, key === "ArrowDown" ? 1 : -1));
    } else if (key === "ArrowRight" || key === "ArrowLeft") {
      const { selectionStart, value } = event.currentTarget;
      const leaving = key === "ArrowRight" && selectionStart === value.length;
      if (highlighted === undefined || !(moving || leaving)) return;
      event.preventDefault();
      move(highlighted + (key === "ArrowRight" ? 1 : -1));
    } else if (key === "Home" || key === "End") setMoving(false);
  }
  return (
    <>
      <label className="icon-search">
        <Search aria-hidden />
        <input
          role="combobox"
          aria-label="Search icons"
          aria-expanded
          aria-haspopup="grid"
          aria-controls={id}
          aria-activedescendant={highlighted === undefined ? undefined : id + highlighted}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search icons"
          value={query}
          onChange={(event) => search(event.target.value)}
          onKeyDown={key}
        />
      </label>
      {project && (
        <div className="project-auto">
          <span>Color · {colors[color]}</span>
          <button
            type="button"
            disabled={project.autoColor}
            onClick={project.resetColor}
            aria-label={project.autoColor ? "Automatic color" : "Use automatic color"}
          >
            {project.autoColor ? "✓ Automatic" : "Use automatic"}
          </button>
        </div>
      )}
      <div className="icon-colors" role="radiogroup" aria-label="Icon color">
        {Object.entries(colors).map(([value, name]) => (
          <label key={value} title={name} data-color={value}>
            <input
              type="radio"
              name={id + "color"}
              aria-label={name}
              checked={color === value}
              onClick={project?.autoColor && color === value ? () => onColor(color) : undefined}
              onChange={() => onColor(value as IconColor)}
            />
            <span aria-hidden />
          </label>
        ))}
      </div>
      {project && (
        <div className="project-auto">
          <span>Icon</span>
          <button
            type="button"
            disabled={project.autoIcon}
            onClick={project.resetIcon}
            aria-label={project.autoIcon ? "Automatic icon" : "Use automatic icon"}
          >
            {project.autoIcon ? "✓ Automatic" : "Use automatic"}
          </button>
        </div>
      )}
      <div className="icon-scroll" ref={scroll} tabIndex={0}>
        <div
          id={id}
          role="grid"
          aria-label="Icons"
          aria-rowcount={rows.length}
          aria-colcount={COLUMNS}
          style={{ height: list.getTotalSize() }}
        >
          {list.getVirtualItems().map(({ index, start, size }) => {
            const row = rows[index]!;
            return (
              <div
                key={index}
                role="row"
                aria-rowindex={index + 1}
                className="icon-row"
                style={{ height: size, transform: "translateY(" + start + "px)" }}
              >
                {"title" in row ? (
                  <span role="gridcell" aria-colspan={COLUMNS}>
                    {row.title}
                  </span>
                ) : (
                  row.icons.map((name, column) => (
                    <div
                      key={name}
                      id={id + (row.start + column)}
                      role="gridcell"
                      aria-label={iconLabel(name)}
                      title={iconLabel(name)}
                      aria-selected={highlighted === row.start + column}
                      aria-current={name === icon || undefined}
                      // Focus stays in the search field.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => choose(name)}
                    >
                      <AppIcon name={name} color={name === icon ? color : undefined} />
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>
      </div>
      <p role="status">
        {failed ? (
          <>
            Could not load all icons.{" "}
            <button type="button" className="text-action" onClick={load}>
              Try again
            </button>
          </>
        ) : !catalog ? (
          "Loading more icons…"
        ) : searching ? (
          icons.length ? (
            icons.length + (icons.length === 1 ? " icon" : " icons")
          ) : (
            "No icons match. Try another word."
          )
        ) : null}
      </p>
    </>
  );
}

export function IconPicker(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        className="icon-trigger"
        disabled={props.disabled}
        aria-label={
          props.project
            ? "Icon and color for " + props.project.label
            : "Icon: " + iconLabel(props.icon)
        }
        data-tooltip="Choose an icon and color"
      >
        {props.project?.preview ?? <AppIcon name={props.icon} color={props.color} />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={"popup icon-picker" + (props.project ? " project-picker" : "")}
          aria-label="Choose an icon"
          align="start"
          sideOffset={6}
          collisionPadding={10}
        >
          <Picker
            {...props}
            onIcon={(icon) => {
              props.onIcon(icon);
              if (!props.project) setOpen(false);
            }}
          />
          {props.project && (
            <Popover.Close type="button" className="soft-btn">
              Done
            </Popover.Close>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
