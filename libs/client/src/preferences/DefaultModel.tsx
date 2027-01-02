import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { usePreferences } from "./store";
import { useAgents, useProviderName } from "../agents/agents";
import { primaryRoot, useChats } from "../chat/state";
import { previewFor, useModelPreviews } from "../chat/modelPreviews";
import { AgentIcon } from "../agents/AgentIcon";
import { ModelMenu, ModelMenuContent } from "../chat/ModelMenu";
import { ThreadOptions } from "./ThreadOptions";
import { modelName } from "../chat/modelChoices";
import { folderLabel } from "./ProjectSettings";

export function DefaultModel({ initialRoot = "" }: { initialRoot?: string }) {
  const {
    provider,
    overrides,
    defaultModel,
    modelOverrides,
    projectTitles,
    update,
    setProjectProvider,
  } = usePreferences();
  const providerName = useProviderName();
  const folders = useChats((s) => s.projectFolders);
  const projects = folders?.filter((folder) => folder.id !== null) ?? [];
  const [root, setRoot] = useState(initialRoot);
  const scope = projects.some((folder) => folder.root === root) ? root : "";
  const parent = primaryRoot(folders, scope);
  const inherited = parent !== scope && overrides[parent];
  const selected = scope ? overrides[scope] : provider;
  const model = scope ? modelOverrides[scope] : defaultModel;
  const [open, setOpen] = useState(false);
  const agents = useAgents((state) => state.all);
  const previews = useModelPreviews((s) => s.catalog);
  const providers = agents.filter((a) => a.enabled);
  const folder = projects.find((f) => f.root === scope);
  const fallback = inherited || provider;
  const fallbackModel = inherited ? modelOverrides[parent] : defaultModel;
  const agent = selected || fallback;
  const current = providers.find((a) => a.id === agent);
  function label(id: string, model?: string) {
    const name = providerName(id);
    if (!model) return name + " · Agent default";
    const option = previewFor(
      previews,
      providers.find((a) => a.id === id),
    ).find((o) => o.id === "model");
    return modelName(option, model) + " · " + name;
  }
  const inheritedLabel = label(fallback, fallbackModel);
  const title =
    !agents.length && !scope
      ? "No agents enabled"
      : (selected ? label(selected, model) : "Inherit " + inheritedLabel) +
        (!current ? " (unavailable)" : "");
  function choose(id: string, model?: string) {
    if (scope) setProjectProvider(scope, id, model);
    else update({ provider: id, defaultModel: model });
    setOpen(false);
  }
  return (
    <section className="prefs-section" data-setting="model">
      <h2>New threads</h2>
      {projects.length > 0 && (
        <div className="prefs-field">
          <label htmlFor="model-scope">Apply to</label>
          <select id="model-scope" value={scope} onChange={(e) => setRoot(e.target.value)}>
            <option value="">Server default</option>
            {projects.map((f) => (
              <option key={f.root} value={f.root}>
                {f.primary ? (projectTitles[f.root] ?? f.name) + " — " : ""}
                {folderLabel(f.root)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="prefs-field">
        <div>
          <label htmlFor="default-model">Default model</label>
          <small id="default-model-source">
            {!scope
              ? "Server default"
              : selected
                ? scope === parent
                  ? "This project"
                  : "This folder"
                : inherited
                  ? "Inherited from project"
                  : "Inherited from server"}
          </small>
        </div>
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger
            className="text-action provider"
            id="default-model"
            aria-describedby="default-model-source"
            title={title}
            disabled={!providers.length && !scope}
          >
            {current && <AgentIcon provider={agent} />}
            <span className="model-label">{title}</span>
            <ChevronDown className="model-chevron" aria-hidden />
          </Popover.Trigger>
          <ModelMenuContent side="bottom" aria-label="Default model">
            <ModelMenu
              providers={providers}
              provider={selected}
              selectedId={model}
              project={folder?.id ?? null}
              previews={previews}
              onSelect={({ agent, choice }) => choose(agent.id, choice.id)}
              onProvider={choose}
              onClose={() => setOpen(false)}
              inherit={
                scope
                  ? {
                      label: inheritedLabel,
                      onSelect: () => {
                        setProjectProvider(scope, null);
                        setOpen(false);
                      },
                    }
                  : undefined
              }
            />
          </ModelMenuContent>
        </Popover.Root>
      </div>
      <ThreadOptions
        key={scope}
        scope={scope}
        parent={parent}
        agent={agent}
        options={previewFor(previews, current)}
      />
    </section>
  );
}
