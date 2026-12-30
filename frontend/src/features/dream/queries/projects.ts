import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { DreamProject, DreamProjectInputInput, DreamProposal } from "../../../api/types.gen";
import { infiniteQueryOptions, queryOptions } from "../../../data/cache/options";
import { optimistic } from "../../../queries/client/client";
import { dreamKeys } from "../../../queries/plugins/dream";
import { write } from "../../../queries/plugins/projects";
// Dream's projects, suggestions and past results.
import { hideProposals } from "../../../queries/plugins/suggestions";

const pageOf = (page: { nextCursor?: string }) => page.nextCursor || undefined;

const projectQueries = {
  changes: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects/{id}/changes", {
          params: { id: String(id) },
        }),
      queryKey: dreamKeys.changes(id),
    }),
  project: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects/{id}", { params: { id: String(id) } }),
      queryKey: dreamKeys.project(id),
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

export const useDeletedProjects = () =>
  useQuery(() => ({ ...projectQueries.deletedProjects(), select: (r) => r.projects ?? [] }));
export const useProjectResults = (id: () => number) =>
  useInfiniteQuery(() => ({
    ...projectQueries.results(id()),
    select: (data) => data.pages.flatMap((page) => page.cards ?? []),
  }));
export const useProject = (id: () => number) => useQuery(() => projectQueries.project(id()));
export const useProjectSources = (id: () => number) =>
  useQuery(() => ({ ...projectQueries.sources(id()), select: (r) => r.sources ?? [] }));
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
    ...projectQueries.changes(id()),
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

export const useSuggest = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/suggest"),
  }));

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
/** Names a project from its brief, within the server's length. */
export const nameProject = async (brief: string) => (await write("name", brief)).slice(0, 100);
