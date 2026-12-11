// Dream's views beyond the deck: Past, projects and the Inbox.
// A separate entry point (its own entry), so they load with the screens that show them.

import { api } from "../../../api/client.ts";
import { infiniteQueryOptions, queryOptions } from "../../cache/options.ts";
import { dreamKeys, type DreamKind } from "./queries.ts";

/** Which of Past's results: every one, the kept and liked, or the discarded. */
export type DreamPastChoice = "" | "kept" | "discarded";

const pageOf = (page: { nextCursor?: string }) => page.nextCursor || undefined;

export const dreamViews = {
  /** The deck of one kind: pending, ready and failed cards, oldest first. */
  changes: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/dream/projects/{id}/changes", {
          params: { id: String(id) },
          signal,
        }),
      queryKey: dreamKeys.changes(id),
    }),
  inbox: () =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/dream/inbox", { query: { status: "pending" }, signal }),
      queryKey: dreamKeys.inbox,
    }),
  /** Decided results of one kind, newest first, with the week's counts. */
  past: (kind: DreamKind, choice: DreamPastChoice) =>
    infiniteQueryOptions({
      getNextPageParam: pageOf,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/dream/past", {
          query: { choice: choice || undefined, cursor: pageParam, kind },
          signal,
        }),
      queryKey: [...dreamKeys.past, kind, choice],
    }),
  project: (id: number) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/dream/projects/{id}", { params: { id: String(id) }, signal }),
      queryKey: dreamKeys.project(id),
    }),
  projects: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/dream/projects", { signal }),
      queryKey: dreamKeys.projects,
    }),
  results: (id: number) =>
    infiniteQueryOptions({
      getNextPageParam: pageOf,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/dream/projects/{id}/results", {
          params: { id: String(id) },
          query: { cursor: pageParam },
          signal,
        }),
      queryKey: dreamKeys.results(id),
    }),
};
