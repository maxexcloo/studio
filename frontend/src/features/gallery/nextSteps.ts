// What the assistant suggests doing next with a finished item (`next-steps`): changes for Edit or
// Recreate, and for an image what animating it could show. Studio keeps them a day; the viewer
// asks for Recreate's and Animate's once an item stays open, so their menus open ready. Refresh
// asks for others.
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { StudioError, api } from "studio-web";
import type { ChatNextStep, StoreMedia } from "studio-web/types";

import { askAssistant } from "../generation/composer/assistData";
import { type Choice, choiceActions } from "../generation/composer/assistMenu";
import { useChatModel } from "../generation/composer/models";

type Mode = "edit" | "recreate" | "motion";
const choices = (steps?: ChatNextStep[]): Choice[] =>
  (steps ?? []).map(({ brief, label, request }) => ({ brief, label, text: request }));

/** Motion ideas come with an image's suggestions when no mode narrows them. */
const narrowed = (item: StoreMedia, mode: Mode) =>
  mode !== "motion" && item.kind === "image" ? mode : undefined;

const nextStepsQuery = (item: StoreMedia, mode: Mode) =>
  queryOptions({
    queryKey: ["next-steps", item.id, narrowed(item, mode) ?? ""],
    queryFn: ({ signal }) =>
      api.request("GET /api/plugins/chat/next-steps/{id}", {
        params: { id: String(item.id) },
        query: { mode: narrowed(item, mode) },
        signal,
      }),
    staleTime: 10 * 60 * 1000,
  });

/** Asks for the item's Recreate and Animate suggestions once it has stayed open a moment. */
export function usePrefetchNextSteps(item: StoreMedia) {
  const client = useQueryClient();
  const chat = useChatModel();
  useEffect(() => {
    if (!chat || item.deletedAt) return;
    const modes: Mode[] = item.kind === "image" ? ["recreate", "motion"] : ["recreate"];
    const timer = setTimeout(() => {
      for (const mode of modes) void client.prefetchQuery(nextStepsQuery(item, mode));
    }, 800);
    return () => clearTimeout(timer);
  }, [item.id, chat]);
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
    if (chat)
      void client
        .fetchQuery(fresh ? { ...options, queryFn: refresh, staleTime: 0 } : options)
        .catch(() => {});
  };
  const list = query.data && choices(mode === "motion" ? query.data.motion : query.data.steps);
  // No assistant model is loaded to write them yet.
  const waiting = query.error instanceof StudioError && query.error.status === 503;
  return {
    load: () => fetch(false),
    suggestions: choiceActions({
      list,
      loading: query.isFetching,
      error: waiting ? "Not available yet." : query.error?.message,
      onPick,
      onRefresh: () => fetch(true),
    }),
  };
}
