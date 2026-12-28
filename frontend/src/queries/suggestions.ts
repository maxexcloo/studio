// What waits for a decision: Dream's projects and changes to them, and Taste's tidy-ups and avoidances.
import { useMutation } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { TasteSuggestion } from "../api/types.gen";
import { ready, settle } from "./client";
import { undoDecision, useProposals } from "./dream-projects";
import { decideSuggestion, undoSuggestion, useSuggestedAvoids, useTaste } from "./taste";

/** How many suggestions wait on Dream's projects and on Taste, and in all. */
export const useSuggestionCounts = () => {
  const proposals = useProposals();
  const taste = useTaste();
  const avoids = useSuggestedAvoids();
  return () => {
    const projects = ready(proposals)?.length ?? 0;
    const lists = (ready(taste)?.suggestions?.length ?? 0) + (ready(avoids)?.length ?? 0);
    return { projects, taste: lists, all: projects + lists };
  };
};

/**
 * Declines Dream's waiting suggestions, if there are any, and the tidy-ups given; `onSuccess` hears
 * how many and what brings them back.
 */
export const useClearSuggestions = (onSuccess: (cleared: number, undo: () => void) => void) =>
  useMutation(() => ({
    mutationFn: async (waiting: { proposals: boolean; tidyUps: TasteSuggestion[] }) => {
      const inbox = waiting.proposals
        ? await api.request("POST /api/plugins/dream/inbox/clear", { body: {} })
        : undefined;
      const refused = await settle(
        waiting.tidyUps.map(({ id }) => decideSuggestion({ id, action: "refuse" })),
      );
      return {
        dismissed: inbox?.dismissed ?? 0,
        ids: inbox?.ids ?? [],
        refused,
      };
    },
    onSuccess: ({ dismissed, ids, refused }) =>
      onSuccess(
        dismissed + refused.length,
        () =>
          void settle<unknown>([
            ...ids.map(undoDecision),
            ...refused.map(({ id }) => undoSuggestion(id)),
          ]),
      ),
  }));
