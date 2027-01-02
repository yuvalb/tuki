import { useDiscard } from "../host/editorDrafts";
import type { ProjectAppearanceEdit } from "@tuki/protocol";
import { ProjectIconPicker } from "./ProjectIconPicker";
import { ChevronRight } from "lucide-react";
import { useState, useRef } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useChats } from "../chat/store";
import { useHost } from "../host/host";

export function ProjectDialog({
  threadId,
  close,
  openFolder,
}: {
  threadId?: string;
  close: () => void;
  openFolder?: () => void;
}) {
  const destination = useChats((s) => s.managedProjects);
  const host = useHost();
  const [name, setName] = useState("");
  const [git, setGit] = useState(false);
  const [options, setOptions] = useState(false);
  const [appearance, setAppearance] = useState<ProjectAppearanceEdit>({});
  const input = useRef<HTMLInputElement>(null);
  const changed = !!appearance.icon || !!appearance.color;
  const guard = useDiscard(!!name || git || changed);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function create() {
    if (pending || !name.trim()) return;
    setPending(true);
    try {
      await host.platform.remote.request(
        threadId
          ? { type: "promoteScratch", threadId, name: name.trim(), ...(changed && { appearance }) }
          : { type: "createProject", name: name.trim(), git, ...(changed && { appearance }) },
      );
      close();
    } catch (reason) {
      setPending(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !pending) guard.confirm(close);
      }}
    >
      <Dialog.Portal>
        {guard.dialog}
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog project-dialog"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            input.current?.focus();
          }}
        >
          <Dialog.Title>{threadId ? "Turn into project" : "New project"}</Dialog.Title>
          <Dialog.Description hidden={!threadId}>
            {threadId
              ? "Keep the conversation and its files in place. Threads sharing this folder will join the project."
              : "Enter a name to create a project. The icon and color are optional."}
          </Dialog.Description>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <div className="project-entry">
              <ProjectIconPicker
                name={name.trim()}
                value={appearance}
                onChange={setAppearance}
                disabled={pending}
              />
              <input
                ref={input}
                aria-label="Project name"
                placeholder="Project name"
                dir="auto"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                disabled={pending}
                required
              />
            </div>
            {!threadId && options && (
              <div className="project-location">
                <label className="project-init row">
                  <input
                    type="checkbox"
                    checked={git}
                    disabled={pending}
                    onChange={(event) => setGit(event.target.checked)}
                  />
                  Initialize Git
                </label>
                {destination && (
                  <div>
                    New folder inside <bdi dir="ltr">{destination}</bdi>
                  </div>
                )}
                {openFolder && (
                  <button
                    type="button"
                    className="text-action"
                    disabled={pending}
                    onClick={() => guard.confirm(openFolder)}
                  >
                    Use an existing folder
                  </button>
                )}
              </div>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="row">
              {!threadId && (
                <button
                  type="button"
                  className="text-action project-options"
                  aria-expanded={options}
                  onClick={() => setOptions(!options)}
                  disabled={pending}
                >
                  <ChevronRight aria-hidden />
                  Options{git && !options ? " · Git" : ""}
                </button>
              )}
              <Dialog.Close type="button" className="soft-btn" disabled={pending}>
                Cancel
              </Dialog.Close>
              <button className="primary-btn" type="submit" disabled={pending || !name.trim()}>
                {pending ? "Creating…" : "Create project"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
