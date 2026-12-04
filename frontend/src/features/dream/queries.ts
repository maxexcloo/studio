import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import type { ChatNote, DreamDigest, DreamResponse, KeepRates } from "../../../../shared/dream";
import type { Inbox } from "../../../../shared/inbox";
import type { MediaItem } from "../../../../shared/media";
import type { Project, ProjectStats } from "../../../../shared/projects";
import type { DreamActivity } from "../../../../shared/taste";
import { api } from "../../api";

export type DreamMedia = "image" | "video";

export type { DreamSettings } from "../../../../shared/dream";
export type DreamItem = MediaItem;
/** A comparison's answer: a side, all or none. */
export { type PairAnswer, dreamPairSides as comparisonVotes } from "../../../../shared/dream";
export type SetOverride = "like" | "discard";
export type SetOverrides = Record<string, SetOverride>;
export type Dream = DreamResponse<DreamItem>;

export const dreamQuery = queryOptions({
  queryKey: ["dream"],
  queryFn: () => api<Dream>("/api/dream"),
  // Only a Dream that is on and not paused has anything new to show or a reason that may clear.
  refetchInterval: (query) =>
    query.state.data?.settings.enabled && !query.state.data.settings.paused ? 15_000 : false,
});
/** The header's count of cards waiting for a verdict. */
export const dreamCountQuery = queryOptions({
  queryKey: ["dream", "count"],
  queryFn: () =>
    api<{ unseen: number; images: number; videos: number; active: boolean }>("/api/dream/count"),
  refetchInterval: (query) => (query.state.data?.active ? 15_000 : false),
  refetchOnWindowFocus: "always",
});
/** The account's Dream keeps by profile, LoRA and caption tag; verdicts refresh it with Dream's. */
export const keepRatesQuery = queryOptions({
  queryKey: ["dream", "keep-rates"],
  queryFn: () => api<KeepRates>("/api/dream/keep-rates"),
  staleTime: 5 * 60_000,
});
export const discardedQuery = (media: DreamMedia) =>
  infiniteQueryOptions({
    queryKey: ["dream", "discarded", media],
    queryFn: ({ pageParam }) =>
      api<{ items: DreamItem[]; nextCursor: string; total: number }>(
        `/api/dream/discarded?media=${media}&limit=40&cursor=${encodeURIComponent(pageParam)}`,
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor || undefined,
  });
export const libraryReviewPath = (item: MediaItem) =>
  `/api/gallery/library-review/${encodeURIComponent(item.id)}`;

export const dreamItemPath = (item: { id: string }, action: string) =>
  `/api/dream/${encodeURIComponent(item.id)}/${action}`;
export const pairAnswerPath = (pairId: string) =>
  `/api/dream/pairs/${encodeURIComponent(pairId)}/answer`;
export const setAnswerPath = (setId: string) =>
  `/api/dream/sets/${encodeURIComponent(setId)}/answer`;

/**
 * Today's share in one line, such as "12/100 images · 0/50 videos today"; after a reset the counts
 * run from it instead.
 */
export const dreamQuota = ({ settings, today, usage = today }: Dream) => {
  const shares = [
    settings.images && `${usage.images}/${settings.dailyImages} images`,
    settings.videos && `${usage.videos}/${settings.dailyVideos} videos`,
  ].filter(Boolean);
  const reset = usage.images !== today.images || usage.videos !== today.videos;
  return shares.length ? `${shares.join(" · ")} ${reset ? "since reset" : "today"}` : "";
};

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
      stats: Record<string, ProjectStats<DreamItem>>;
      chats: AttachedChat[];
    }>("/api/dream/projects"),
});
export const projectPath = (project: { id: string }, action = "") =>
  `/api/dream/projects/${encodeURIComponent(project.id)}${action && `/${action}`}`;
/** A project's results for its detail view, newest first, a page at a time. */
export const projectResultsQuery = (projectId: string) =>
  infiniteQueryOptions({
    queryKey: ["dream", "projects", projectId, "results"],
    queryFn: ({ pageParam }) =>
      api<{ items: DreamItem[]; nextCursor: string }>(
        `${projectPath({ id: projectId }, "results")}?cursor=${pageParam}`,
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor || undefined,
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

/** What Dream proposes in Dream › Projects' Inbox (backend/domain/inbox.ts). */
export const inboxQuery = queryOptions({
  queryKey: ["dream", "inbox"],
  queryFn: () => api<Inbox<DreamItem>>("/api/dream/inbox"),
  refetchInterval: 60_000,
});
export const proposalPath = (proposal: { id: string }, action: "accept" | "dismiss" | "undo") =>
  `/api/dream/inbox/${encodeURIComponent(proposal.id)}/${action}`;

/** Dream › This Week (backend/domain/dream-digest.ts). */
export const weekQuery = queryOptions({
  queryKey: ["dream", "week"],
  queryFn: () => api<DreamDigest<DreamItem>>("/api/dream/week"),
});

export const historyQuery = (media: DreamMedia) =>
  queryOptions({
    queryKey: ["dream", "history", media],
    queryFn: () => api<{ items: DreamActivity[] }>(`/api/dream/history?media=${media}`),
  });
