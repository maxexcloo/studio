// What the assistant suggests doing next with a finished item (`next-steps`): changes for Edit or
// Recreate, and for an image what animating it could show. Studio keeps them a day; the viewer
// asks for every menu's once an item stays open, Edit's first as the slowest, so they open ready. Studio
// writes them in the background and its `chat.next-steps` event fills them in. Refresh asks for
// others.
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { StudioError, api } from "studio-web";
import { type NextSteps, chatKeys } from "studio-web/chat";
import type { ChatNextStep, StoreMedia } from "studio-web/types";

import { askAssistant } from "../generation/composer/assistData";
import { type Choice, choiceActions } from "../generation/composer/assistMenu";
import { useChatModel } from "../generation/composer/models";
import { recordOpened } from "../settings/recordUsage";

type Mode = "edit" | "recreate" | "motion";
const choices = (steps?: ChatNextStep[]): Choice[] =>
  (steps ?? []).map(({ brief, label, request }) => ({ brief, label, text: request }));

/** Motion ideas come with an image's suggestions when no mode narrows them. */
const narrowed = (item: StoreMedia, mode: Mode) =>
  mode !== "motion" && item.kind === "image" ? mode : undefined;

/** Steps that were written, rather than still being written or failed. */
const written = (data?: NextSteps): data is Exclude<NextSteps, { status: string }> =>
  !!data && !("status" in data) && !("error" in data);

const nextStepsQuery = (item: StoreMedia, mode: Mode) =>
  queryOptions<NextSteps>({
    queryKey: chatKeys.nextSteps(item.id, narrowed(item, mode) ?? ""),
    queryFn: async ({ client, queryKey, signal }) => {
      const answer = await api.request("GET /api/plugins/chat/next-steps/{id}", {
        params: { id: String(item.id) },
        query: { mode: narrowed(item, mode) },
        signal,
      });
      // Their event can arrive before the answer that they are being written.
      const filled = client.getQueryData<NextSteps>(queryKey);
      return "status" in answer && written(filled) ? filled : answer;
    },
    // Steps still being written wait for their event; failed ones are asked for again when next
    // wanted.
    staleTime: ({ state }) =>
      written(state.data) ? 10 * 60 * 1000 : state.data && "status" in state.data ? Infinity : 0,
  });

/** Asks for the item's Edit, Recreate and Animate suggestions once it has stayed open a moment. */
export function usePrefetchNextSteps(item: StoreMedia) {
  const client = useQueryClient();
  const chat = useChatModel();
  const schedule = useEffectEvent(() => {
    if (!chat || item.deletedAt) return;
    const modes: Mode[] = item.kind === "image" ? ["edit", "recreate", "motion"] : ["recreate"];
    const timer = setTimeout(() => {
      for (const mode of modes) void client.prefetchQuery(nextStepsQuery(item, mode));
    }, 800);
    return () => clearTimeout(timer);
  });
  useEffect(() => schedule(), [item.id, chat]);
}

/** The item's suggestions for one menu, as menu items with Refresh, and `load` for its opening. */
export function useNextSteps(
  item: StoreMedia,
  mode: Mode,
  onPick: (request: string, label: string) => void,
) {
  const client = useQueryClient();
  const chat = useChatModel();
  const options = nextStepsQuery(item, mode);
  const query = useQuery({ ...options, enabled: false });
  const refresh = () =>
    askAssistant(chat!, { action: "next-steps", mediaId: item.id, mode: narrowed(item, mode) });
  const fetch = (fresh: boolean) => {
    if (!chat) return;
    const loaded = client.fetchQuery(
      fresh ? { ...options, queryFn: refresh, staleTime: 0 } : options,
    );
    if (fresh) void loaded.catch(() => {});
    else recordOpened(mode === "motion" ? "animate" : "viewer", loaded);
  };
  const data = query.data;
  const pending = !!data && "status" in data;
  const failed = data && "error" in data ? data.error : undefined;
  const list = written(data) ? choices(mode === "motion" ? data.motion : data.steps) : undefined;
  // No chat model can write them yet.
  const waiting =
    (query.error instanceof StudioError && query.error.status === 503) ||
    !!failed?.startsWith("Not available yet");
  return {
    load: () => fetch(false),
    suggestions: choiceActions({
      list,
      loading: query.isFetching || pending,
      error: waiting ? "Not available yet." : (failed ?? query.error?.message),
      onPick,
      onRefresh: () => fetch(true),
      surface: mode === "motion" ? "animate" : "viewer",
    }),
  };
}
