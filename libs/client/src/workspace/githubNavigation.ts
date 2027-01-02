import { observeRequest } from "../observeRequest";
import { useEffect, useMemo, useState } from "react";
import type {
  GithubDetail,
  GithubHistory,
  GithubPage,
  GithubProject as Project,
  GithubKind,
  GithubLink,
  GithubTrends,
} from "@tuki/protocol";
import { useHost } from "../host/host";
import { usePreferences } from "../preferences/store";
import { useChats } from "../chat/store";

export const tabs = { pull: "Pull requests", issue: "Issues", run: "Actions", linked: "Linked" };
export type Tab = keyof typeof tabs;
export type { Project };
type Target = { kind: GithubKind; id: string };

export const allRuns = { workflowId: "", workflow: "", branch: "" };

type Selection = {
  tab: Tab;
  target?: Target;
  page: number;
  filter: string;
  days: number;
  runFilter: typeof allRuns;
};

type Result =
  | { type: "loading" }
  | { type: "error"; error: string }
  | { type: "linked" }
  | { type: "detail"; detail: GithubDetail }
  | { type: "list"; page: GithubPage }
  | { type: "history"; history: GithubHistory }
  | { type: "trends"; trends: GithubTrends };

export function useGithubNavigation(
  threadId: string,
  trackedId?: string,
  initialLink?: GithubLink,
) {
  const host = useHost();
  const [project, setProject] = useState<Project>();
  const [selection, select] = useState<Selection>(() => ({
    tab: initialLink ? "linked" : "pull",
    filter: "open",
    page: 1,
    days: 0,
    runFilter: allRuns,
    target: initialLink && { kind: initialLink.kind, id: initialLink.id },
  }));
  const { tab, target, days } = selection;
  const repo = project?.repo ?? initialLink?.repo;
  const thread = useChats((s) => s.threads[threadId]);
  const folders = usePreferences((s) => s.trackedRepositories[thread?.workspace ?? ""]);
  const links = (thread?.githubLinks ?? project?.links ?? []).filter(
    (l) =>
      l.trackedId === trackedId ||
      (!trackedId && !folders?.some((folder) => folder.id === l.trackedId)),
  );
  const link = links.find(
    (l) =>
      l.trackedId === trackedId && l.repo === repo && l.kind === target?.kind && l.id === target.id,
  );
  const pullRevision = link?.kind === "pull" ? link.revision : undefined;

  // Every visit has its own identity, including Back followed by reopening the same pull.
  const visit = useMemo(
    () => ({ host, threadId, trackedId, selection, pullRevision }),
    [host, threadId, trackedId, selection, pullRevision],
  );
  const [loaded, setLoaded] = useState<{ visit: typeof visit; result: Result }>();
  const result: Result = loaded?.visit === visit ? loaded.result : { type: "loading" };

  function navigate(change: Partial<Selection>) {
    const next = { ...selection, ...change };
    select(next);
    return next;
  }

  useEffect(() => {
    let current = true;
    const { page, filter, runFilter } = selection;
    const { workflowId, branch } = runFilter;
    async function load(): Promise<Result | undefined> {
      const request = { type: "github", trackedId, threadId } as const;
      const info = await host.platform.remote.request({
        ...request,
        repo: "",
        action: { type: "project" },
      });
      if (!current) return;
      setProject(info);
      if (repo && repo !== info.repo) {
        // Never follow an old issue or pull number into a replacement origin.
        navigate({ target: undefined, days: 0, runFilter: allRuns, page: 1 });
        return;
      }
      const cmd = { ...request, repo: info.repo };
      if (target)
        return {
          type: "detail",
          detail: await host.platform.remote.request({
            ...cmd,
            action: { type: "read", ...target },
          }),
        };
      if (tab === "linked") return { type: "linked" };
      if (tab !== "run")
        return {
          type: "list",
          page: await host.platform.remote.request({
            ...cmd,
            action: { type: "list", kind: tab, state: filter, page },
          }),
        };
      if (days)
        return {
          type: "trends",
          trends: await host.platform.remote.request({
            ...cmd,
            action: { type: "trends", workflowId, branch, days },
          }),
        };
      return {
        type: "history",
        history: await host.platform.remote.request({
          ...cmd,
          action: { type: "history", workflowId, branch, page },
        }),
      };
    }
    void load()
      .then((data) => {
        if (current && data) setLoaded({ visit, result: data });
      })
      .catch((error) => {
        if (current) setLoaded({ visit, result: { type: "error", error: String(error) } });
      });
    return () => {
      current = false;
    };
  }, [visit]);

  const [base, setBase] = useState<{ repo: string; branch: string }>();
  useEffect(() => {
    if (!repo || tab !== "pull" || target) return;
    return observeRequest(
      host.platform.remote.request({
        type: "github",
        threadId,
        trackedId,
        repo,
        action: { type: "defaultBranch" },
      }),
      (branch) => setBase({ repo, branch }),
      () => setBase(undefined),
    );
  }, [host, threadId, trackedId, repo, tab, target]);

  return {
    visit,
    result,
    selection,
    navigate,
    project,
    link,
    links,
    root: thread?.workspace,
    reviewRoot: trackedId ? folders?.find((f) => f.id === trackedId)?.path : thread?.workspace,
    defaultBranch: base?.repo === project?.repo ? (base?.branch ?? "") : "",
  };
}
