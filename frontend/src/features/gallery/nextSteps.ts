// What the assistant suggests doing next with a finished item (`next-steps`): changes for Edit or
// Recreate, and for an image what animating it could show. They load as a menu opens and stay
// fresh ten minutes; Refresh asks for others.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChatNextStep, StoreMedia } from "studio-web/types";

import { askAssistant } from "../generation/composer/assistData";
import { type Choice, choiceActions } from "../generation/composer/assistMenu";
import { useChatModel } from "../generation/composer/models";

type Mode = "edit" | "recreate" | "motion";
const choices = (steps?: ChatNextStep[]): Choice[] =>
  (steps ?? []).map(({ brief, label, request }) => ({ brief, label, text: request }));

/** The item's suggestions for one menu, as menu items with Refresh, and `load` for its opening. */
export function useNextSteps(
  item: StoreMedia,
  mode: Mode,
  onPick: (request: string, label: string) => void,
) {
  const client = useQueryClient();
  const chat = useChatModel();
  // Motion ideas come with an image's suggestions when no mode narrows them.
  const queryKey = ["next-steps", item.id, mode === "motion" ? "" : mode];
  const queryFn = () =>
    askAssistant(chat!, {
      action: "next-steps",
      mediaId: item.id,
      ...(mode !== "motion" && item.kind === "image" && { mode }),
    });
  const query = useQuery({ enabled: false, queryFn, queryKey });
  const fetch = (staleTime: number) => {
    if (chat) void client.fetchQuery({ queryFn, queryKey, staleTime }).catch(() => {});
  };
  const list = query.data && choices(mode === "motion" ? query.data.motion : query.data.steps);
  return {
    load: () => fetch(10 * 60 * 1000),
    suggestions: choiceActions({
      list,
      loading: query.isFetching,
      error: query.error?.message,
      onPick,
      onRefresh: () => fetch(0),
    }),
  };
}
