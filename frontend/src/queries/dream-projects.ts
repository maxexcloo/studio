// Dream's projects, suggestions and past results.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/solid-query";

import { api } from "../api/client";
import type {
  DreamProject,
  DreamProjectInputInput,
  DreamProposal,
  StudioResponse,
} from "../api/types.gen";
import type { DreamKind } from "../data/plugins/dream/queries";
import { dreamKeys } from "../data/plugins/dream/queries";
import { dreamViews, type DreamPastChoice } from "../data/plugins/dream/views";
import { byName } from "../lib/sort";
import { optimistic, queryClient } from "./client";
import { useAssistantModel } from "./composer";
import { gated } from "./gate";
import { hasPlugin, useMe } from "./settings";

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
/** Changes some of a project's settings, sending back only what its input holds, as the server refuses any other field. */
export const useEditProject = () => {
  const save = useMutation(() => ({ mutationFn: saveProject }));
  return (p: DreamProject, patch: Partial<DreamProjectInputInput>) => {
    save.mutate({
      id: p.id,
      input: {
        animationTheme: p.animationTheme,
        brief: p.brief,
        cast: p.cast,
        constraints: p.constraints,
        enabled: p.enabled,
        favoured: p.favoured,
        localTaste: p.localTaste,
        name: p.name,
        tryOff: p.tryOff,
        version: p.version,
        ...patch,
      },
    });
  };
};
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

/** Dream's waiting suggestions; none while Dream is off. */
export const useProposals = () => {
  const me = useMe();
  return useQuery(() => ({
    ...gated(dreamViews.inbox(), hasPlugin(me, "dream"), null),
    select: (r: StudioResponse<"GET /api/plugins/dream/inbox"> | null) => r?.proposals ?? [],
  }));
};
export const useSuggest = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/suggest"),
  }));
type Inbox = StudioResponse<"GET /api/plugins/dream/inbox">;
const showProposals = (change: (waiting: DreamProposal[]) => DreamProposal[]) =>
  queryClient.setQueryData<Inbox | null>(
    dreamKeys.inbox,
    (inbox) => inbox && { ...inbox, proposals: change(inbox.proposals ?? []) },
  );
const showAgain = (back: DreamProposal[]) =>
  void showProposals((waiting) => [
    ...waiting.filter((p) => !back.some((x) => x.id === p.id)),
    ...back,
  ]);
/** Takes waiting suggestions, or the one given, off every screen at once, and answers what shows them again. */
export const hideProposals = (id?: number) => {
  const all = queryClient.getQueryData<Inbox | null>(dreamKeys.inbox)?.proposals ?? [];
  const gone = all.filter((p) => id === undefined || p.id === id);
  showProposals((waiting) => waiting.filter((p) => !gone.some((x) => x.id === p.id)));
  return () => showAgain(gone);
};

type Decision = {
  id: number;
  action: "accept" | "dismiss";
  reason?: string;
  draft?: DreamProjectInputInput;
};
/**
 * Decides a suggestion, whose card goes at once and comes back if that is refused; `onSuccess` hears
 * of it once it lands, even after its card has gone.
 */
export const useDecide = (onSuccess: (p: DreamProposal) => void) => {
  const decide = useMutation(() => ({
    onSuccess,
    mutationFn: ({ id, action, reason, draft }: Decision) =>
      api.request("PUT /api/plugins/dream/inbox/{id}/decision", {
        params: { id: String(id) },
        body: { action, reason, draft },
      }),
  }));
  return optimistic(decide, ({ id }: Decision) => hideProposals(id));
};
/** Takes a decision back, and its suggestion shows again. */
export const undoDecision = async (id: number) =>
  showAgain([
    await api.request("DELETE /api/plugins/dream/inbox/{id}/decision", {
      params: { id: String(id) },
    }),
  ]);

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
