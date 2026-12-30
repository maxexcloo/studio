// What Chat and the item menus use of Dream's projects, kept here as one plugin never imports another.
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query";

import { api } from "../../api/client";
import { dreamKeys, dreamQueries } from "../../data/plugin-cache/dream";
import { byName } from "../../lib/lists/sort";
import { useMe } from "../account/settings";
import { useAssistantModel } from "../models/assistant";

export const useProjects = (on: () => boolean = () => true) =>
  useQuery(() => ({
    ...dreamQueries.projects(),
    enabled: on(),
    select: (r) => [...(r.projects ?? [])].sort(byName),
  }));

/** The chats attached to projects, while `on`. */
export const useProjectChats = (on: () => boolean) =>
  useQuery(() => ({ ...dreamQueries.chats(), enabled: on(), select: (r) => r.chats ?? [] }));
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

/** Studio's chat model writing one text of a project from what it is given. */
export const write = async (action: string, prompt: string) =>
  (
    await api.request("POST /api/assistant", { body: { action, model: "", prompt } })
  ).text?.trim() ?? "";
/** Writes a new project's brief from what it carries on, such as a chat or pictures' prompts. */
export const briefFrom = (from: string) => write("brief", from.slice(0, 8000));
/** Whether Studio can write a project's texts for the account. */
export const useWrites = () => {
  const me = useMe();
  const writer = useAssistantModel();
  return () => !!me.data?.access.features?.promptAssistant && !!writer();
};
