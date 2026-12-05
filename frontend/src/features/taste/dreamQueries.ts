// The Dream records Taste's screens and the LoRA picker read: keep rates, chat notes and the
// choices chats remember.
import { queryOptions } from "@tanstack/react-query";

import type { ChatNote, KeepRates } from "../../../shared/dream";
import type { Project } from "../../../shared/projects";
import { api } from "../../api";

/** The account's Dream keeps by profile, LoRA and caption tag; verdicts refresh it with Dream's. */
export const keepRatesQuery = queryOptions({
  queryKey: ["dream", "keep-rates"],
  queryFn: () => api<KeepRates>("/api/dream/keep-rates"),
  staleTime: 5 * 60_000,
});
/** A chat attached to a project, and when it last asked for something. */
interface AttachedChat {
  chat: string;
  projectId: string;
  at: string;
}
export const projectsQuery = queryOptions({
  queryKey: ["dream", "projects"],
  queryFn: () =>
    api<{
      projects: Project[];
      chats: AttachedChat[];
    }>("/api/dream/projects"),
});
/** The context chats gave Studio, which Dream may draw on (backend/domain/chat-notes.ts). */
export const chatNotesQuery = queryOptions({
  queryKey: ["dream", "notes"],
  queryFn: () => api<{ notes: ChatNote[] }>("/api/dream/notes"),
});

/** A chat's model, by profile or tier, as MCP remembers it. */
type ChatModel = { profile_id: string } | { tier: string };
/** What a chat's later generate calls keep from its earlier ones (backend/mcp/project.js). */
export interface RememberedChat {
  chat: string;
  image?: ChatModel;
  video?: ChatModel;
  loras?: false;
  count?: number;
  title?: string;
  references?: { count: number; until: string };
  at: string;
}
export const chatChoicesQuery = queryOptions({
  queryKey: ["dream", "chat-choices"],
  queryFn: () => api<{ chats: RememberedChat[] }>("/api/chat-choices"),
});
