// Dream's projects, suggestions and past results.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { DreamProjectInputInput } from "../api/types.gen";
import { dreamKeys, type DreamKind } from "../data/plugins/dream/queries";
import { dreamViews, type DreamPastChoice } from "../data/plugins/dream/views";
import { queryClient } from "./client";

export const useProjects = () =>
  useQuery(() => ({
    ...dreamViews.projects(),
    select: (r) => [...(r.projects ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
  }));
export const useProjectResults = (id: () => number) =>
  useInfiniteQuery(() => ({
    ...dreamViews.results(id()),
    select: (data) => data.pages[0]?.cards ?? [],
  }));
export const useProject = (id: () => number) => useQuery(() => dreamViews.project(id()));
export const useProjectChanges = (id: () => number) =>
  useQuery(() => ({ ...dreamViews.changes(id()), select: (r) => r.changes ?? [] }));
export const useUndoProjectChange = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/dream/projects/{id}/undo", { params: { id: String(id) } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: dreamKeys.projects }),
  }));
const refreshProjects = () => queryClient.invalidateQueries({ queryKey: dreamKeys.projects });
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
  useQuery(() => ({ ...dreamViews.inbox(), select: (r) => r.proposals ?? [] }));
const refreshInbox = () =>
  Promise.all([queryClient.invalidateQueries({ queryKey: dreamKeys.inbox }), refreshProjects()]);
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

export const usePast = (kind: () => DreamKind, choice: () => DreamPastChoice) =>
  useInfiniteQuery(() => dreamViews.past(kind(), choice()));
const refreshPast = () => queryClient.invalidateQueries({ queryKey: dreamKeys.past });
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

/** AI Suggest for a project's Avoid field, from its brief. */
export const suggestAvoid = async (brief: string) =>
  (
    await api.request("POST /api/plugins/chat/assistant", {
      body: { action: "avoid", model: "", prompt: brief },
    })
  ).text ?? "";
