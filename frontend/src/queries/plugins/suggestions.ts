// What waits for a decision: Dream's projects and changes to them, and Taste's tidy-ups and avoidances.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type { DreamProposal, StudioResponse, TasteSuggestion } from "../../api/types.gen";
import { dreamKeys, dreamQueries } from "../../data/plugin-cache/dream";
import { tasteKeys } from "../../data/plugin-cache/taste";
import { hasPlugin, useMe } from "../account/settings";
import { optimistic, queryClient, ready, settle } from "../client/client";
import { gated } from "../client/gate";
import {
  decideSuggestion,
  hideTidyUps,
  undoSuggestion,
  useSuggestedAvoids,
  useTaste,
} from "./taste";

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
 * Declines Dream's waiting suggestions, if there are any, and the tidy-ups given, whose cards go at
 * once; `onSuccess` hears how many and what brings them back.
 */
export const useClearSuggestions = (onSuccess: (cleared: number, undo: () => void) => void) => {
  const clear = useMutation(() => ({
    mutationFn: async (waiting: { proposals: boolean; tidyUps: TasteSuggestion[] }) => {
      const inbox = waiting.proposals
        ? await api.request("POST /api/plugins/dream/inbox/clear", { body: {} })
        : undefined;
      const refused = await settle(
        waiting.tidyUps.map((suggestion) => decideSuggestion({ suggestion, action: "refuse" })),
      );
      return { dismissed: inbox?.dismissed ?? 0, ids: inbox?.ids ?? [], refused };
    },
    onSuccess: ({ dismissed, ids, refused }) =>
      onSuccess(
        dismissed + refused.length,
        () =>
          void settle([...ids.map(undoDecision), ...refused.map(({ id }) => undoSuggestion(id))]),
      ),
    // One Studio refused to clear shows again.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: dreamKeys.inbox });
      void queryClient.invalidateQueries({ queryKey: tasteKeys.profile });
    },
  }));
  return optimistic(clear, ({ proposals, tidyUps }) => {
    if (proposals) hideProposals();
    hideTidyUps(tidyUps);
  });
};

/** Dream's waiting suggestions; none while Dream is off. */
export const useProposals = () => {
  const me = useMe();
  return useQuery(() => ({
    ...gated(dreamQueries.inbox(), hasPlugin(me, "dream"), null),
    select: (r: StudioResponse<"GET /api/plugins/dream/inbox"> | null) => r?.proposals ?? [],
  }));
};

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

/** Takes a decision back, and its suggestion shows again. */
export const undoDecision = async (id: number) =>
  showAgain([
    await api.request("DELETE /api/plugins/dream/inbox/{id}/decision", {
      params: { id: String(id) },
    }),
  ]);
