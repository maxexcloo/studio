// Dream's projects, suggestions and past results.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { DreamProject, DreamProjectInputInput, DreamProposal } from "../api/types.gen";
import type { DreamKind } from "../data/plugins/dream/queries";
import { dreamKeys } from "../data/plugins/dream/queries";
import { dreamViews, type DreamPastChoice } from "../data/plugins/dream/views";
import { byName } from "../lib/sort";
import { ready, reportError } from "./client";
import { decideSuggestion, undoSuggestion, useTaste } from "./taste";

export const useProjects = (on: () => boolean = () => true) =>
  useQuery(() => ({
    ...dreamViews.projects(),
    enabled: on(),
    select: (r) => [...(r.projects ?? [])].sort(byName),
  }));
export const useDeletedProjects = () =>
  useQuery(() => ({ ...dreamViews.deletedProjects(), select: (r) => r.projects ?? [] }));
export const useProjectResults = (id: () => number) =>
  useInfiniteQuery(() => ({
    ...dreamViews.results(id()),
    select: (data) => data.pages.flatMap((page) => page.cards ?? []),
  }));
export const useProject = (id: () => number) => useQuery(() => dreamViews.project(id()));
export const useProjectSources = (id: () => number) =>
  useQuery(() => ({ ...dreamViews.sources(id()), select: (r) => r.sources ?? [] }));
/** Takes a source out of a project; what it imported or brought stays. */
export const useRemoveSource = () =>
  useMutation(() => ({
    mutationFn: ({ project, source }: { project: number; source: number }) =>
      api.request("DELETE /api/plugins/dream/projects/{id}/sources/{source}", {
        params: { id: String(project), source: String(source) },
      }),
  }));
export const useProjectChanges = (id: () => number) =>
  useQuery(() => ({
    ...dreamViews.changes(id()),
    select: (r) => r.changes ?? [],
  }));
export const useUndoProjectChange = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/dream/projects/{id}/undo", {
        params: { id: String(id) },
      }),
  }));
export const saveProject = ({ id, input }: { id?: number; input: DreamProjectInputInput }) =>
  id
    ? api.request("PUT /api/plugins/dream/projects/{id}", {
        params: { id: String(id) },
        body: input,
      })
    : api.request("POST /api/plugins/dream/projects", { body: input });
export const useSaveProject = () => useMutation(() => ({ mutationFn: saveProject }));
type Gone = Pick<DreamProject, "id" | "name">;
/** Deletes a project; `onSuccess` hears of it even after its card has gone. */
export const useDeleteProject = (onSuccess: (p: Gone) => void) =>
  useMutation(() => ({
    onSuccess: (_, p) => onSuccess(p),
    mutationFn: (p: Gone) =>
      api.request("DELETE /api/plugins/dream/projects/{id}", {
        params: { id: String(p.id) },
      }),
  }));
/** Brings a deleted project back. One already back stays as it is, as Undo would revert its last edit. */
export const useRestoreProject = () =>
  useMutation(() => ({
    mutationFn: async (id: number) => {
      const params = { id: String(id) };
      const project = await api.request("GET /api/plugins/dream/projects/{id}", { params });
      if (project.archived)
        await api.request("POST /api/plugins/dream/projects/{id}/undo", { params });
    },
  }));

/** The chats attached to projects, while `on`. */
export const useProjectChats = (on: () => boolean) =>
  useQuery(() => ({ ...dreamViews.chats(), enabled: on(), select: (r) => r.chats ?? [] }));
/** Attaches a chat to a project, or detaches it given none. */
export const useAttachChat = () => {
  const client = useQueryClient();
  return useMutation(() => ({
    mutationFn: ({ chat, project }: { chat: string; project?: number }) =>
      project
        ? api.request("PUT /api/plugins/dream/chats/{chat}", {
            params: { chat },
            body: { projectId: project },
          })
        : api.request("DELETE /api/plugins/dream/chats/{chat}", { params: { chat } }),
    onSuccess: () => client.invalidateQueries({ queryKey: dreamKeys.chats }),
  }));
};

export const useProposals = () =>
  useQuery(() => ({ ...dreamViews.inbox(), select: (r) => r.proposals ?? [] }));
/** How many suggestions wait on Dream › Suggestions, Dream's and Taste's. */
export const useSuggestionCount = () => {
  const proposals = useProposals();
  const taste = useTaste();
  return () => (ready(proposals)?.length ?? 0) + (ready(taste)?.suggestions?.length ?? 0);
};
export const useSuggest = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/suggest"),
  }));
const undoDecision = (id: number) =>
  api.request("DELETE /api/plugins/dream/inbox/{id}/decision", { params: { id: String(id) } });

/** Waits for every change and reports the first that failed, so the rest still count. */
const settle = async <T>(changes: Promise<T>[]) => {
  const settled = await Promise.allSettled(changes);
  const failed = settled.find((r) => r.status === "rejected");
  if (failed) reportError(failed.reason);
  return settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
};
/** Declines every waiting suggestion, Dream's and Taste's; `onSuccess` hears how many and what brings them back. */
export const useClearSuggestions = (onSuccess: (cleared: number, undo: () => void) => void) => {
  const taste = useTaste();
  return useMutation(() => ({
    mutationFn: async () => {
      const tidyUps = ready(taste)?.suggestions ?? [];
      const { ids } = await api.request("POST /api/plugins/dream/inbox/clear", { body: {} });
      const refused = await settle(
        tidyUps.map((s) => decideSuggestion({ id: s.id, action: "refuse" })),
      );
      return { ids: ids ?? [], refused: refused.map((s) => s.id) };
    },
    onSuccess: ({ ids, refused }) =>
      onSuccess(
        ids.length + refused.length,
        () => void settle<unknown>([...ids.map(undoDecision), ...refused.map(undoSuggestion)]),
      ),
  }));
};
/** Decides a suggestion; `onSuccess` hears of it once it lands, even after its card has gone. */
export const useDecide = (onSuccess: (p: DreamProposal) => void) =>
  useMutation(() => ({
    onSuccess,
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
  }));
export const useUndoDecision = () => useMutation(() => ({ mutationFn: undoDecision }));

export const usePast = (kind: () => DreamKind | "", choice: () => DreamPastChoice) =>
  useInfiniteQuery(() => dreamViews.past(kind(), choice()));
export const useAcceptDiscard = () =>
  useMutation(() => ({
    mutationFn: (mediaId: number) =>
      api.request("POST /api/plugins/dream/discarded/{id}/accept", {
        params: { id: String(mediaId) },
      }),
  }));
export const useDeleteDiscards = () =>
  useMutation(() => ({
    mutationFn: (all?: boolean) =>
      api.request("DELETE /api/plugins/dream/discarded", {
        query: all ? { all: "true" } : {},
      }),
  }));

/**
 * Writes or improves one text of a project's brief with Studio's chat model: the Brief from the
 * name, the others from the name and Brief; text already written is improved.
 */
export const writeBrief = async (
  field: "description" | "styles" | "avoid",
  sent: { name: string; brief: string; value: string },
) =>
  (
    await api.request("POST /api/plugins/chat/assistant", {
      body: {
        action: { avoid: "avoid", description: "brief", styles: "style" }[field],
        model: "",
        prompt: [
          sent.name && `Project: ${sent.name}`,
          field !== "description" && sent.brief && `Brief: ${sent.brief}`,
          sent.value && `Current text: ${sent.value}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    })
  ).text?.trim() ?? "";
