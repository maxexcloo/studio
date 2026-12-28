// Dream's projects, suggestions and past results.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { DreamProject, DreamProjectInputInput, DreamProposal } from "../api/types.gen";
import type { DreamKind } from "../data/plugins/dream/queries";
import { dreamKeys } from "../data/plugins/dream/queries";
import { dreamViews, type DreamPastChoice } from "../data/plugins/dream/views";
import { byName } from "../lib/sort";
import { ready, settle } from "./client";
import { useAssistantModel } from "./composer";
import { hasPlugin, useMe } from "./settings";
import { useTaste } from "./taste";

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
/** How many suggestions wait on Dream's projects and on Taste's lists. */
export const useSuggestionCounts = () => {
  const proposals = useProposals();
  const taste = useTaste();
  return () => ({
    projects: ready(proposals)?.length ?? 0,
    taste: ready(taste)?.suggestions?.length ?? 0,
  });
};
export const useSuggest = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/suggest"),
  }));
const undoDecision = (id: number) =>
  api.request("DELETE /api/plugins/dream/inbox/{id}/decision", { params: { id: String(id) } });

/** Declines every waiting suggestion of Dream's; `onSuccess` hears how many and what brings them back. */
export const useClearInbox = (onSuccess: (cleared: number, undo: () => void) => void) =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/clear", { body: {} }),
    onSuccess: ({ dismissed, ids }) =>
      onSuccess(dismissed, () => void settle((ids ?? []).map(undoDecision))),
  }));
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
/** Takes a decision back; `onSuccess` hears of the suggestion, which waits again. */
export const useUndoDecision = (onSuccess: (p: DreamProposal) => void) =>
  useMutation(() => ({ mutationFn: undoDecision, onSuccess }));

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

/** Studio's chat model writing one text of a project from what it is given. */
const write = async (action: string, prompt: string) =>
  (
    await api.request("POST /api/plugins/chat/assistant", { body: { action, model: "", prompt } })
  ).text?.trim() ?? "";
/**
 * Writes or improves one text of a project's brief: the Brief from the name, the others from the
 * name and Brief; text already written is improved.
 */
export const writeBrief = (
  field: "description" | "styles" | "avoid",
  sent: { name: string; brief: string; value: string },
) =>
  write(
    { avoid: "avoid", description: "brief", styles: "style" }[field],
    [
      sent.name && `Project: ${sent.name}`,
      field !== "description" && sent.brief && `Brief: ${sent.brief}`,
      sent.value && `Current text: ${sent.value}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
/** Writes a new project's brief from what it carries on, such as a chat or pictures' prompts. */
export const briefFrom = (from: string) => write("brief", from.slice(0, 8000));
/** Names a project from its brief, within the server's length. */
export const nameProject = async (brief: string) => (await write("name", brief)).slice(0, 100);
/** Whether Studio can write a project's texts for the account. */
export const useWrites = () => {
  const me = useMe();
  const writer = useAssistantModel();
  return () => hasPlugin(me, "chat") && !!me.data?.access.features?.promptAssistant && !!writer();
};
