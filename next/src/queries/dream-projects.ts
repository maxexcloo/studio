// Dream's projects, suggestions and past results.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import type { DreamProjectInputInput } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { type DreamKind } from "./dream";
import { onEvent } from "./events";
import { keys } from "./keys";

const k = {
  projects: [...keys.dream, "projects"],
  results: (id: number) => [...keys.dream, "results", id],
  inbox: [...keys.dream, "inbox"],
  past: (kind: DreamKind, choice: string) => [...keys.dream, "past", kind, choice],
};

export const useProjects = () =>
  useQuery(() => ({
    queryKey: k.projects,
    queryFn: async () => (await api.request("GET /api/plugins/dream/projects")).projects ?? [],
  }));
export const useProjectResults = (id: () => number) =>
  useQuery(() => ({
    queryKey: k.results(id()),
    queryFn: async () =>
      (
        await api.request("GET /api/plugins/dream/projects/{id}/results", {
          params: { id: String(id()) },
        })
      ).cards ?? [],
  }));
export const useProject = (id: () => number) =>
  useQuery(() => ({
    queryKey: [...k.projects, id()],
    queryFn: () =>
      api.request("GET /api/plugins/dream/projects/{id}", { params: { id: String(id()) } }),
  }));
export const useProjectChanges = (id: () => number) =>
  useQuery(() => ({
    queryKey: [...k.projects, id(), "changes"],
    queryFn: async () =>
      (
        await api.request("GET /api/plugins/dream/projects/{id}/changes", {
          params: { id: String(id()) },
        })
      ).changes ?? [],
  }));
export const useUndoProjectChange = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/dream/projects/{id}/undo", { params: { id: String(id) } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: k.projects }),
  }));
const refreshProjects = () => queryClient.invalidateQueries({ queryKey: k.projects });
export const useSaveProject = () =>
  useMutation(() => ({
    mutationFn: ({ id, input }: { id?: number; input: DreamProjectInputInput }) =>
      id
        ? api.request("PUT /api/plugins/dream/projects/{id}", {
            params: { id: String(id) },
            body: input,
          })
        : api.request("POST /api/plugins/dream/projects", { body: input }),
    onSettled: refreshProjects,
  }));
export const useDeleteProject = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/dream/projects/{id}", { params: { id: String(id) } }),
    onSettled: refreshProjects,
  }));

export const useProposals = () =>
  useQuery(() => ({
    queryKey: k.inbox,
    queryFn: async () =>
      (await api.request("GET /api/plugins/dream/inbox", { query: { status: "pending" } }))
        .proposals ?? [],
  }));
const refreshInbox = () =>
  Promise.all([queryClient.invalidateQueries({ queryKey: k.inbox }), refreshProjects()]);
export const useSuggest = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/suggest"),
    onSettled: refreshInbox,
  }));
export const useClearInbox = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/clear", { body: {} }),
    onSettled: refreshInbox,
  }));
export const useDecide = () =>
  useMutation(() => ({
    mutationFn: ({
      id,
      action,
      reason,
      draft,
    }: {
      id: number;
      action: "accept" | "dismiss";
      reason?: string;
      draft?: DreamProjectInputInput;
    }) =>
      api.request("PUT /api/plugins/dream/inbox/{id}/decision", {
        params: { id: String(id) },
        body: { action, reason, draft },
      }),
    onSettled: refreshInbox,
  }));
export const useUndoDecision = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/dream/inbox/{id}/decision", { params: { id: String(id) } }),
    onSettled: refreshInbox,
  }));

export const usePast = (kind: () => DreamKind, choice: () => string) =>
  useInfiniteQuery(() => ({
    queryKey: k.past(kind(), choice()),
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      api.request("GET /api/plugins/dream/past", {
        query: {
          kind: kind(),
          ...(choice() && { choice: choice() }),
          ...(pageParam && { cursor: pageParam }),
        },
      }),
    getNextPageParam: (last) => last.nextCursor || undefined,
  }));
const refreshPast = () => queryClient.invalidateQueries({ queryKey: [...keys.dream, "past"] });
export const useAcceptDiscard = () =>
  useMutation(() => ({
    mutationFn: (mediaId: number) =>
      api.request("POST /api/plugins/dream/discarded/{id}/accept", {
        params: { id: String(mediaId) },
      }),
    onSettled: refreshPast,
  }));
export const useDeleteDiscards = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/plugins/dream/discarded"),
    onSettled: refreshPast,
  }));

onEvent("dream.project", () => void refreshProjects());
onEvent("dream.proposal", () => void refreshInbox());

/** AI Suggest for a project's Avoid field, from its brief. */
export const suggestAvoid = async (brief: string) =>
  (
    await api.request("POST /api/plugins/chat/assistant", {
      body: { action: "avoid", model: "", prompt: brief },
    })
  ).text ?? "";
