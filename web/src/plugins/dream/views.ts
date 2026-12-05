// Dream's views beyond the deck: Review, Discards, History, This Week, projects and the Inbox.
// A separate entry point (studio-web/dream), so they load with the screens that show them.
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client.ts";
import { dreamKeys, type DreamKind, type DreamView } from "./queries.ts";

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
  history: (kind: DreamKind) =>
    infiniteQueryOptions({
      getNextPageParam: pageOf,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request("GET /api/plugins/dream/history", {
          query: { before: pageParam, kind },
          signal,
        }),
      queryKey: [...dreamKeys.history, kind],
    }),
  inbox: () =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/dream/inbox", { query: { status: "pending" }, signal }),
      queryKey: dreamKeys.inbox,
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
  view: (view: DreamView, kind: DreamKind) =>
    infiniteQueryOptions({
      getNextPageParam: pageOf,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam, signal }) =>
        api.request(
          view === "review" ? "GET /api/plugins/dream/review" : "GET /api/plugins/dream/discarded",
          { query: { cursor: pageParam, kind }, signal },
        ),
      queryKey: [...dreamKeys.view(view), kind],
    }),
  week: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/dream/week", { signal }),
      queryKey: dreamKeys.week,
    }),
};
