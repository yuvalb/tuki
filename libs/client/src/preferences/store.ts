import { useMemo } from "react";
import { useStore } from "zustand";
import { hostStore, localHost } from "../host/host";
import type { PreferenceState } from "../host/preferences";
import { primaryRoot, useChats } from "../chat/state";
import { useShallow } from "zustand/react/shallow";
import { projectChoices, projectLabels, type ProjectLabelMode } from "../model/projects";

export const usePreferences = hostStore((host) => host.preferences);
/** Choices about this window, such as its theme, follow the server it signed in to. */
export const useViewerPreferences = <T>(selector: (state: PreferenceState) => T) =>
  useStore(localHost.preferences, selector);

export function useProjectChoices() {
  return useChats(useShallow(projectChoices));
}

export function useDefaultProject() {
  const projects = useProjectChoices();
  return useChats(({ selected, threads }) => {
    const root = threads[selected]?.workspace;
    return root && projects.includes(root) ? root : projects[0];
  });
}

export function useProjectProvider() {
  const { overrides, provider } = usePreferences();
  const folders = useChats((s) => s.projectFolders);
  return (root: string) => overrides[root] ?? overrides[primaryRoot(folders, root)] ?? provider;
}

// The chat switcher already presents the full path below duplicate names.
export function useProjectLabel(mode: ProjectLabelMode = "name") {
  const titles = usePreferences((s) => s.projectTitles);
  const folders = useChats((s) => s.projectFolders);
  return useMemo(() => projectLabels(folders, titles, mode), [folders, titles, mode]);
}
