import { editorDrafts } from "../host/editorDrafts";
import { useChatActions } from "../chat/store";
import { Check, Ellipsis, X } from "lucide-react";
import { useRef, useState } from "react";
import type { ProjectFolder, ProjectAppearanceEdit } from "@tuki/protocol";
import { useChats } from "../chat/state";
import { usePreferences, useProjectLabel } from "./store";
import { useHost } from "../host/host";
import { ProjectIconPicker } from "../projects/ProjectIconPicker";

type Draft = { title?: string; appearance?: ProjectAppearanceEdit };
const useEdit = editorDrafts<Draft>();
type Props = { initialProject?: string; defaults?: (root: string) => void };

type Project = ProjectFolder & { id: string };

// Older profiles still use the verbatim spelling as their preferences key.
export function folderLabel(root: string) {
  if (!root.startsWith("\\\\?\\UNC\\")) return root;
  const rest = root.slice(8);
  if (rest.length + 2 >= 248 || rest.split("\\").some((name) => !name || /[. ]$|[/:?]/.test(name)))
    return root;
  return "\\\\" + rest;
}

export function ProjectSettings({ initialProject, defaults }: Props) {
  const { addProject } = useChatActions();
  const removed = usePreferences((s) => s.removedProjects);
  const [error, setError] = useState("");
  const folders = useChats((s) => s.projectFolders);
  const projects = folders?.filter((f): f is Project => f.primary && f.id !== null) ?? [];
  const label = useProjectLabel("distinct");
  return (
    <section className="prefs-section" data-setting="display" aria-label="Projects">
      {projects.map((project) => (
        <ProjectDisplay
          key={project.id}
          project={project}
          label={label(project.root)}
          defaults={defaults}
          selected={project.id === initialProject}
        />
      ))}
      {!projects.length && <p>Open a project to customize its name and icon.</p>}
      {removed.length > 0 && (
        <details>
          <summary>Removed projects</summary>
          {removed.map((root) => (
            <div key={root} className="prefs-field">
              <span dir="auto" style={{ overflowWrap: "anywhere" }}>
                {folderLabel(root)}
              </span>
              <button
                className="soft-btn"
                onClick={() => {
                  setError("");
                  void addProject(root).catch((reason) =>
                    setError(
                      reason instanceof Error ? reason.message : "Could not open the folder.",
                    ),
                  );
                }}
              >
                Reopen
              </button>
            </div>
          ))}
          {error && <p role="alert">{error}</p>}
        </details>
      )}
    </section>
  );
}

function ProjectDisplay({
  project,
  label,
  defaults,
  selected,
}: {
  project: Project;
  label: string;
  defaults?: Props["defaults"];
  selected: boolean;
}) {
  const host = useHost();
  const saved = usePreferences((s) => s.projectTitles[project.root] ?? "");
  const legacyIcon = usePreferences((s) => s.projectIcons[project.root]);
  const savedIcon = usePreferences((s) => s.projectAppearances[project.root]?.icon);
  const savedColor = usePreferences((s) => s.projectAppearances[project.root]?.color);
  const offline = useChats((s) => s.disconnected);
  const [draft, setDraft] = useEdit(project.id);
  const [editing, setEditing] = useState(false);
  const [details, setDetails] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  function update({ title, appearance }: Draft) {
    if (title === saved) title = undefined;
    if (appearance) {
      const { icon, color } = appearance;
      appearance = {
        ...(icon !== undefined && (legacyIcon || icon !== (savedIcon ?? null)) && { icon }),
        ...(color !== undefined && color !== (savedColor ?? null) && { color }),
      };
      if (!Object.keys(appearance).length) appearance = undefined;
    }
    setDraft(title === undefined && !appearance ? undefined : { title, appearance });
  }
  const title = (draft?.title ?? saved).trim();
  const changed = title !== saved || !!draft?.appearance;
  function cancel() {
    setDraft(undefined, draft);
    setEditing(false);
    setError("");
    requestAnimationFrame(() => button.current?.focus());
  }
  async function save() {
    if (saving || offline) return;
    if (!changed) {
      cancel();
      return;
    }
    setSaving(true);
    setError("");
    try {
      await host.platform.remote.request({
        type: "setProjectDisplay",
        projectId: project.id,
        ...(title !== saved && { title: title || null }),
        ...(draft?.appearance && { appearance: draft.appearance }),
      });
      cancel();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the project.");
    } finally {
      setSaving(false);
    }
  }
  const path = folderLabel(project.root);
  return (
    <div
      className="project-display"
      role="group"
      aria-label={label}
      data-current={selected || undefined}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <ProjectIconPicker
          root={project.root}
          name={label}
          value={draft?.appearance ?? {}}
          onChange={(appearance) => update({ ...draft, appearance })}
          disabled={saving}
        />
        {editing || draft?.title !== undefined ? (
          <input
            type="text"
            autoFocus={editing}
            aria-label="Display name"
            dir="auto"
            value={draft?.title ?? saved}
            placeholder={project.name}
            disabled={saving}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => update({ ...draft, title: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancel();
              }
            }}
          />
        ) : (
          <button
            type="button"
            ref={button}
            className="project-rename"
            title={path}
            disabled={saving}
            onClick={() => setEditing(true)}
          >
            <span dir="auto">{label}</span>
          </button>
        )}
        {editing || draft ? (
          <>
            <button
              type="submit"
              className="icon"
              aria-label={saving ? "Saving…" : "Save changes"}
              disabled={saving || offline}
            >
              <Check />
            </button>
            <button
              type="button"
              className="icon"
              aria-label="Cancel"
              disabled={saving}
              onClick={cancel}
            >
              <X />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="icon"
            aria-label={"More settings for " + label}
            aria-expanded={details}
            onClick={() => setDetails(!details)}
          >
            <Ellipsis />
          </button>
        )}
      </form>
      {details && (
        <div className="project-details">
          <bdi dir="ltr">{path}</bdi>
          {defaults && (
            <button className="text-action" onClick={() => defaults(project.root)}>
              New thread defaults
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
