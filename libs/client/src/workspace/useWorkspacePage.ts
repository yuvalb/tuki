import { previewQuery } from "./parts";
import { useEffect, useEffectEvent, useState, useRef } from "react";
import type { RepositoryTarget } from "@tuki/protocol";
import type { WorkspacePage, WorkspaceQuery } from "../platform/workspace";
import { useHost } from "../host/host";
import { requestMessage } from "../observeRequest";
import { useWorkspaceRefresh } from "./useWorkspaceRefresh";

export function errorText(reason: unknown) {
  return requestMessage(reason).replace(/^Error invoking remote method .*?: (?:Error: )?/, "");
}

export type Workspace = ReturnType<typeof useWorkspacePage>;
export function useWorkspacePage(
  root: string,
  initial: () => WorkspaceQuery,
  loaded: (page: WorkspacePage, query: WorkspaceQuery) => void,
  { chooseHtml = false, repository }: { chooseHtml?: boolean; repository?: RepositoryTarget },
) {
  const host = useHost();
  const [requested, setQuery] = useState(initial);
  const didLoad = useEffectEvent(loaded);
  const [page, setPage] = useState<WorkspacePage>();
  const [error, setError] = useState("");
  const [working, setBusy] = useState(false);
  const [refresh, reload] = useWorkspaceRefresh(
    root,
    requested.type === "changes" || (requested.type === "document" && !!requested.revision),
  );
  const readId = useRef(0);
  const [notice, setNotice] = useState<{
    text: string;
    error?: boolean;
    staging?: boolean;
    commitError?: boolean;
  }>();

  const [choosing, setChoosing] = useState(chooseHtml);
  // A project link may initially resolve to a folder. Once editing a file,
  // refreshing it must never replace the editor with a directory listing.
  const readQuery = useEffectEvent((): WorkspaceQuery =>
    requested.type === "document" && requested.allowFolder && page?.type === "document"
      ? { type: "document", path: page.path }
      : requested,
  );
  useEffect(() => {
    const id = ++readId.current;
    const read = readQuery();
    const preview =
      read.type === "document" && !read.revision && !repository
        ? previewQuery(read.path)
        : undefined;
    void host.platform.workspace
      .query(root, preview ?? read, repository)
      .then((result) => {
        if (id !== readId.current) return;
        setError("");
        setPage((previous) =>
          (result.type === "part" || result.type === "archive") &&
          previous?.type === result.type &&
          previous.path === result.path &&
          previous.version === result.version
            ? previous
            : result,
        );
        didLoad(result, requested);
      })
      .catch((reason: unknown) => {
        if (id !== readId.current) return;
        setChoosing(false);
        setError(errorText(reason));
      });
    return () => {
      readId.current++;
    };
  }, [root, requested, host, repository, refresh]);
  // A project link already returned the folder listing. Use it without a second read.
  const query: WorkspaceQuery =
    requested.type === "document" && page?.type === "files"
      ? { type: "files", path: page.path }
      : requested;
  const path = page && "path" in page ? page.path : "path" in query ? query.path : "";
  const revision = query.type === "document" ? query.revision : undefined;
  const patch = revision === "staged" || revision === "working" ? revision : undefined;

  function navigate(next: WorkspaceQuery) {
    readId.current++;
    setChoosing(false);
    setNotice(undefined);
    setPage(undefined);
    setError("");
    setQuery(next);
  }

  async function reread(path: string) {
    const id = ++readId.current;
    try {
      const result = await host.platform.workspace.query(root, {
        type: "document",
        path,
      });
      if (id !== readId.current || result.type !== "document" || result.path !== path)
        throw new Error("The file changed again. Try reloading it.");
      if (result.warning) throw new Error(result.warning);
      setError("");
      setPage(result);
      return result.text;
    } catch (reason) {
      if (id === readId.current) setError(errorText(reason));
      throw reason;
    }
  }
  return {
    root,
    repository,
    path,
    page,
    query,
    revision,
    patch,
    notice,
    setNotice,
    working,
    setBusy,
    error,
    choosing,
    setChoosing,
    reload,
    navigate,
    reread,
  };
}
