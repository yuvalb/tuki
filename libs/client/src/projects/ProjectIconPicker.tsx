import type { IconColor, ProjectAppearanceEdit } from "@tuki/protocol";
import { suggestProject } from "./suggestProject";
import { AppIcon } from "../iconPicker/AppIcon";
import { IconPicker } from "../iconPicker/IconPicker";
import { usePreferences } from "../preferences/store";
import { useChats } from "../chat/state";
import { useMemo } from "react";

export function projectSymbol(icon: string, color: IconColor, legacy?: string) {
  return legacy ? (
    <b className="legacy-project-icon" aria-hidden="true" data-color={color}>
      {legacy}
    </b>
  ) : (
    <AppIcon name={icon} color={color} />
  );
}

export function useProjectSymbol() {
  const folders = useChats((s) => s.projectFolders);
  const icons = usePreferences((s) => s.projectIcons);
  const appearances = usePreferences((s) => s.projectAppearances);
  return useMemo(() => {
    const roots = new Map(folders?.filter((f) => f.primary).map((f) => [f.id, f.root]));
    const owners = new Map(
      folders?.map((f) => [f.root, f.id === null ? null : (roots.get(f.id) ?? f.root)]),
    );
    return (path: string) => {
      const owner = owners.get(path);
      if (owner === null) return null;
      const root = owner ?? path;
      const a = appearances[root];
      return projectSymbol(
        a?.icon ?? a?.suggestedIcon ?? "folder",
        a?.color ?? a?.suggestedColor ?? "default",
        icons[root],
      );
    };
  }, [folders, icons, appearances]);
}

export function ProjectIconPicker({
  root,
  name,
  value,
  onChange,
  disabled,
}: {
  root?: string;
  name: string;
  value: ProjectAppearanceEdit;
  onChange: (edit: ProjectAppearanceEdit) => void;
  disabled: boolean;
}) {
  const all = usePreferences((s) => s.projectAppearances);
  const icons = usePreferences((s) => s.projectIcons);
  const saved = root ? all[root] : undefined;
  const legacy = root && value.icon === undefined ? icons[root] : undefined;
  const suggested =
    saved ??
    (root || !name
      ? { suggestedIcon: "folder", suggestedColor: "default" as const }
      : suggestProject(name, all, icons));
  const manual = value.icon === undefined ? saved?.icon : value.icon;
  const tint = value.color === undefined ? saved?.color : value.color;
  const icon = manual ?? suggested.suggestedIcon;
  const color = tint ?? suggested.suggestedColor;
  return (
    <IconPicker
      icon={icon}
      color={color}
      disabled={disabled}
      project={{
        label: legacy ? name + " · " + legacy : name || "New project",
        preview: projectSymbol(icon, color, legacy),
        autoIcon: !manual && !legacy,
        autoColor: !tint,
        resetIcon: () => onChange({ ...value, icon: null }),
        resetColor: () => onChange({ ...value, color: null }),
      }}
      onIcon={(icon) => onChange({ ...value, icon })}
      onColor={(color) => onChange({ ...value, color })}
    />
  );
}
