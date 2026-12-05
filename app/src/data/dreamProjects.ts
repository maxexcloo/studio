// Dream projects (a brief, a pinned person and generation limits that steer Dream), their change
// log, and the Inbox of changes and new projects Dream suggests. Saving sends the version it was
// loaded at, so a change made elsewhere since is refused rather than overwritten.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, dreamKeys } from "studio-web";
import { dreamViews } from "studio-web/dream";
import type { DreamProject, DreamProjectInput, DreamProposal } from "studio-web/types";

import { useAccess } from "./compose";
import { useChatModel } from "./models";

export type { DreamProject, DreamProjectInput, DreamProposal };

export const useProjects = () => useQuery(dreamViews.projects());
export const useProject = (id: number, enabled = true) =>
  useQuery({ ...dreamViews.project(id), enabled });
export const useChanges = (id: number) => useQuery(dreamViews.changes(id));
export const useInbox = () => useQuery(dreamViews.inbox());

export const blankProject: DreamProjectInput = {
  brief: { description: "" },
  constraints: {},
  enabled: true,
  name: "",
};

/** What the editor and the sheet's switches send back for a project. */
export const inputOf = (project: DreamProject): DreamProjectInput => ({
  animationTheme: project.animationTheme,
  brief: project.brief,
  constraints: project.constraints,
  enabled: project.enabled,
  favoured: project.favoured,
  localTaste: project.localTaste,
  name: project.name,
  person: project.person,
  version: project.version,
});

const id = (value: number) => ({ id: String(value) });

export function useProjectActions() {
  const client = useQueryClient();
  const settle = () => client.invalidateQueries({ queryKey: dreamKeys.projects });

  const save = useMutation({
    mutationFn: ({ input, project }: { input: DreamProjectInput; project?: number }) =>
      project
        ? api.request("PUT /api/plugins/dream/projects/{id}", { body: input, params: id(project) })
        : api.request("POST /api/plugins/dream/projects", { body: input }),
    onSettled: settle,
  });

  /** Deletes a project; its results stay in the gallery. */
  const archive = useMutation({
    mutationFn: (project: number) =>
      api.request("DELETE /api/plugins/dream/projects/{id}", { params: id(project) }),
    onSettled: settle,
  });

  /** Takes back the project's latest change. */
  const undo = useMutation({
    mutationFn: (project: number) =>
      api.request("POST /api/plugins/dream/projects/{id}/undo", { params: id(project) }),
    onSettled: settle,
  });

  return { archive, save, undo };
}

export function useInboxActions() {
  const client = useQueryClient();
  const settle = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: dreamKeys.inbox }),
      client.invalidateQueries({ queryKey: dreamKeys.projects }),
    ]);

  /** Accepts a suggestion as written, or with the editor's changes. */
  const accept = useMutation({
    mutationFn: ({ draft, proposal }: { draft?: DreamProjectInput; proposal: number }) =>
      api.request("PUT /api/plugins/dream/inbox/{id}/decision", {
        body: { action: "accept", draft },
        params: id(proposal),
      }),
    onSettled: settle,
  });

  /** Declines a suggestion, with an optional reason Dream learns from. */
  const decline = useMutation({
    mutationFn: ({ proposal, reason }: { proposal: number; reason?: string }) =>
      api.request("PUT /api/plugins/dream/inbox/{id}/decision", {
        body: { action: "dismiss", reason },
        params: id(proposal),
      }),
    onSettled: settle,
  });

  const clear = useMutation({
    mutationFn: (reason?: string) =>
      api.request("POST /api/plugins/dream/inbox/clear", { body: { reason } }),
    onSettled: settle,
  });

  return { accept, clear, decline };
}

/** Writes or improves a project's brief with Studio's chat model, from its name and current text. */
export function useBriefWriter() {
  const access = useAccess();
  const chat = useChatModel();
  const write = useMutation({
    mutationFn: ({ brief, name }: { brief: string; name: string }) =>
      api.request("POST /api/plugins/chat/assistant", {
        body: {
          action: "brief",
          model: chat ?? "",
          prompt: [name, brief].filter(Boolean).join("\n\n"),
        },
      }),
  });
  return { available: access.assistant && Boolean(chat), write };
}
