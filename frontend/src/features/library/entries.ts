// Library records on studio-web: every record of a kind, and saving, deleting, restoring, merging
// and deciding drafts. The Library plugin's events refresh the lists; nothing refetches here.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { api, queries } from "studio-web";
import { type LibraryEntry, type LibraryProposal, libraryQueries } from "studio-web/library";
import type { JSONValue } from "studio-web/types";

export type { LibraryEntry, LibraryProposal };
export type Data = Record<string, JSONValue>;

export const dataOf = (entry: { data: JSONValue } | undefined): Data =>
  entry?.data && typeof entry.data === "object" && !Array.isArray(entry.data) ? entry.data : {};
export const textOf = (value: JSONValue | undefined) => (typeof value === "string" ? value : "");
export const numberOf = (value: JSONValue | undefined) =>
  typeof value === "number" ? value : undefined;
export const wordsOf = (value: JSONValue | undefined) =>
  Array.isArray(value) ? value.filter((word): word is string => typeof word === "string") : [];
/** A person's gallery images, the cover first. */
export const personImages = (data: Data) =>
  Array.isArray(data.referenceIds)
    ? data.referenceIds.filter((id): id is number => typeof id === "number")
    : [];

/** Every record of a kind, its pages loading one after another, A–Z by ID as the server sends. */
export function useAllEntries(kind: string, enabled = true) {
  const list = useInfiniteQuery({ ...libraryQueries.items(kind), enabled });
  const { fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = list;
  // A page that failed stops the run; the error shows, and the next load starts it again.
  const more = hasNextPage && !isFetchNextPageError;
  useEffect(() => {
    // Every caller shares the query, so one caller's request must not cancel another's.
    if (more && !isFetchingNextPage) void fetchNextPage({ cancelRefetch: false });
  }, [fetchNextPage, more, isFetchingNextPage]);
  const items = useMemo(
    () => (list.data?.pages ?? []).flatMap((page) => page.items ?? []),
    [list.data],
  );
  return {
    error: list.error,
    items,
    // Still loading until the last page arrives, so filters and counts see every record.
    isPending: enabled && (list.isPending || more),
  };
}

/** Pending drafts of shared records, which administrators approve or decline, by kind. */
export function useDrafts(kind: string, enabled: boolean) {
  const proposals = useQuery({ ...libraryQueries.proposals(), enabled });
  return useMemo(
    () =>
      (proposals.data ?? []).filter(
        (proposal) => proposal.status === "pending" && proposal.entry.kind === kind,
      ),
    [proposals.data, kind],
  );
}

/**
 * Saving sends the version it was loaded at, so a change made elsewhere is refused, not lost. A form
 * shows its failure inline; a switch (`inline` false) leaves it to the shared failure banner.
 */
export const useSaveEntry = (inline = true) =>
  useMutation({
    meta: { inlineError: inline },
    mutationFn: (entry: LibraryEntry) =>
      api.request("PUT /api/plugins/library/items/{kind}/{id...}", {
        body: entry,
        params: { id: entry.id, kind: entry.kind },
      }),
  });

export const useDeleteEntry = () =>
  useMutation({
    meta: { inlineError: true },
    mutationFn: (entry: Pick<LibraryEntry, "id" | "kind" | "version">) =>
      api.request("DELETE /api/plugins/library/items/{kind}/{id...}", {
        params: { id: entry.id, kind: entry.kind },
        query: { version: String(entry.version) },
      }),
  });

/** Accepting saves the draft's record; declining keeps the record as it is. */
export const useDecideDraft = () =>
  useMutation({
    meta: { inlineError: true },
    mutationFn: ({
      decision,
      proposal,
    }: {
      decision: "accept" | "decline";
      proposal: LibraryProposal;
    }) =>
      api.request("POST /api/plugins/library/proposals/{id}/decision", {
        body: { decision, version: proposal.version },
        params: { id: proposal.id },
      }),
  });

/** Folds `sources` into `target`, whose own settings win, and deletes the sources. */
export const useMergeEntries = () =>
  useMutation({
    meta: { inlineError: true },
    mutationFn: ({
      kind,
      sources,
      target,
    }: {
      kind: string;
      sources: LibraryEntry[];
      target: LibraryEntry;
    }) =>
      api.request("POST /api/plugins/library/merge/{kind}", {
        body: {
          sources: sources.map(({ id, version }) => ({ id, version })),
          target: { id: target.id, version: target.version },
        },
        params: { kind },
      }),
  });

/** What this account may see and change in the Library. */
export function useLibraryAccess() {
  const me = useQuery(queries.me()).data;
  const features = me?.access.features ?? {};
  const plugins = me?.enabledPlugins ?? [];
  return {
    admin: me?.role === "administrator",
    assistant: Boolean(features.promptAssistant && plugins.includes("chat")),
    characters: Boolean(features.characters),
    loras: Boolean(features.loras),
    uncensored: Boolean(features.uncensoredModels),
  };
}

/** A record's ID from its name: "Soft Light" reads "soft-light". */
export const idFromName = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-");

/** The ID of a new record nobody reads by ID, such as a person: its name's, made unique. */
export const autoId = (name: string) =>
  `${idFromName(name) || "record"}-${Date.now().toString(36)}`;

/** `id`, or the first `id-copy`, `id-copy-2`… that `taken` doesn't hold. */
export function copyId(id: string, taken: Set<string>) {
  let copied = `${id}-copy`;
  for (let n = 2; taken.has(copied); n++) copied = `${id}-copy-${n}`;
  return copied;
}

/** Downloads a record as the JSON the Library stores. */
export function downloadEntry(entry: LibraryEntry) {
  const blob = new Blob([`${JSON.stringify(entry, null, 2)}\n`], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${entry.id.replace(/[^\w.-]+/g, "-")}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** A value as JSON with its keys sorted, so equal forms compare equal however they were built. */
export const stable = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
