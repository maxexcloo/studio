// A Library record's earlier versions and restoring one, and the drafts waiting for approval.
// Restoring and deciding send the version they were shown, so a change made elsewhere since is
// refused rather than overwritten; the Library plugin's events refresh both lists.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { api, StudioError } from "studio-web";
import { type LibraryEntry, libraryQueries } from "studio-web/library";

export function useVersions(kind: string, id: string, enabled: boolean) {
  const list = useInfiniteQuery({ ...libraryQueries.versions(kind, id), enabled, retry: false });
  // A record that was never saved twice has no history, which Studio answers with 404.
  const none = list.error instanceof StudioError && list.error.status === 404;
  return {
    ...list,
    failed: list.isError && !none,
    versions: (list.data?.pages ?? []).flatMap((page) => page.versions ?? []),
  };
}

export const useRestoreVersion = () =>
  useMutation({
    mutationFn: ({ entry, from }: { entry: LibraryEntry; from: number }) =>
      api.request("POST /api/plugins/library/versions/{kind}/{id...}", {
        body: { from, version: entry.version },
        params: { id: entry.id, kind: entry.kind },
      }),
  });

export const useProposals = (enabled: boolean) =>
  useQuery({ ...libraryQueries.proposals(), enabled });

export const useDecide = () =>
  useMutation({
    mutationFn: ({
      decision,
      id,
      version,
    }: {
      decision: "accept" | "decline";
      id: string;
      version: number;
    }) =>
      api.request("POST /api/plugins/library/proposals/{id}/decision", {
        body: { decision, version },
        params: { id },
      }),
  });
