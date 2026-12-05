import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client.ts";
import type { DreamCard, StudioResponse } from "../../api/types.gen.ts";

export type DreamState = StudioResponse<"GET /api/plugins/dream/state">;
export type DreamCards = StudioResponse<"GET /api/plugins/dream/cards">;
export type DreamKind = "image" | "video";
/** The card lists beyond the deck, newest first. */
export type DreamView = "discarded" | "review";
export type { DreamCard };

// Every key starts with ["plugin", "dream"], so one invalidation of `all` refreshes Dream.
export const dreamKeys = {
  all: ["plugin", "dream"],
  cards: ["plugin", "dream", "cards"],
  changes: (id: number) => ["plugin", "dream", "projects", id, "changes"] as const,
  history: ["plugin", "dream", "history"],
  inbox: ["plugin", "dream", "inbox"],
  project: (id: number) => ["plugin", "dream", "projects", id] as const,
  projects: ["plugin", "dream", "projects"],
  results: (id: number) => ["plugin", "dream", "projects", id, "results"] as const,
  state: ["plugin", "dream", "state"],
  view: (view: DreamView) => ["plugin", "dream", "view", view] as const,
  week: ["plugin", "dream", "week"],
} as const;

const pageOf = (page: { nextCursor?: string }) => page.nextCursor || undefined;

export const dreamQueries = {
  /** The deck of one kind: pending, ready and failed cards, oldest first. */
  cards: (kind: DreamKind) =>
    queryOptions({
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/dream/cards", { query: { kind }, signal }),
      queryKey: [...dreamKeys.cards, kind],
    }),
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
  state: () =>
    queryOptions({
      queryFn: ({ signal }) => api.request("GET /api/plugins/dream/state", { signal }),
      queryKey: dreamKeys.state,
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
