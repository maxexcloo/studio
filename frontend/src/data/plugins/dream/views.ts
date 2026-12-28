// Dream's views beyond the deck: projects and the Inbox.
// A separate entry point, so they load with the screens that show them.

import { api } from "../../../api/client.ts";
import { infiniteQueryOptions, queryOptions } from "../../cache/options.ts";
import { dreamKeys } from "./queries.ts";

const pageOf = (page: { nextCursor?: string }) => page.nextCursor || undefined;

export const dreamViews = {
  changes: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects/{id}/changes", {
          params: { id: String(id) },
        }),
      queryKey: dreamKeys.changes(id),
    }),
  /** The chats attached to projects. */
  chats: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/chats"),
      queryKey: dreamKeys.chats,
    }),
  inbox: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/inbox", { query: { status: "pending" } }),
      queryKey: dreamKeys.inbox,
    }),
  project: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects/{id}", { params: { id: String(id) } }),
      queryKey: dreamKeys.project(id),
    }),
  projects: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/projects"),
      queryKey: dreamKeys.projects,
    }),
  /** The deleted projects, which Undo brings back. */
  deletedProjects: () =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects", { query: { archived: "true" } }),
      queryKey: [...dreamKeys.projects, "deleted"],
    }),
  results: (id: number) =>
    infiniteQueryOptions({
      getNextPageParam: pageOf,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        api.request("GET /api/plugins/dream/projects/{id}/results", {
          params: { id: String(id) },
          query: { cursor: pageParam },
        }),
      queryKey: dreamKeys.results(id),
    }),
  /** What was added to a project from Civitai, Reddit or the gallery, newest first. */
  sources: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects/{id}/sources", { params: { id: String(id) } }),
      queryKey: dreamKeys.sources(id),
    }),
};
