// Dream's comparisons waiting for a verdict, which Studio keeps apart from Dream's feed: each shows
// as a comparison whose sides are named by what the planner varied ("With X", "X 0.6", a model).
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api, dreamKeys } from "studio-web";
import type { DreamCard, DreamCardPage, DreamFeedbackInput } from "studio-web/types";

import { showUndo } from "../../ui/notify";
import { galleryViewPath } from "../gallery/viewerLink";
import type { Comparison } from "./comparisons";

export const dreamComparisonPath = (id: number) => `/compare/dream/${id}`;
export const comparisonsPath = galleryViewPath("image", "comparisons");

/** Comparisons judged this session, kept out of sight until Dream's events drop them. */
const decided = new Set<number>();

/** The comparisons ready to judge, oldest first. */
export const waitingComparisons = (page: DreamCardPage | undefined) =>
  (page?.cards ?? []).filter((card) => card.status === "ready" && !decided.has(card.id));

type Inputs = { sides?: { label?: string }[] };

/** A Dream comparison as Compare shows one: its question, its prompt and a side per run. */
export function dreamComparison(card: DreamCard): Comparison {
  const inputs = card.inputs as Inputs | null;
  return {
    createdAt: card.createdAt,
    id: card.id,
    prompt: card.prompt,
    status: card.status,
    title: card.question || "Which Is Better?",
    variants: (card.jobs ?? []).map((job, position) => ({
      jobId: job.id,
      kind: card.kind,
      label: inputs?.sides?.[position]?.label || job.label || "",
      mediaIds: job.mediaIds,
      model: job.model,
      position,
      progress: job.progress,
      provider: card.provider,
      status: job.status,
    })),
  };
}

/**
 * Judges a Dream comparison and moves on to `next` (else back to Comparisons) at once; a banner
 * offers Undo, which returns the comparison and opens it again.
 */
export function useJudgeComparison() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const undo = useMutation({
    mutationFn: async (id: number) => {
      await api.request("DELETE /api/plugins/dream/cards/{id}/verdict", {
        params: { id: String(id) },
      });
      // The comparison opens again once the list has it back, ahead of Dream's event.
      await client.refetchQueries({ queryKey: dreamKeys.comparisons });
    },
    onSuccess: (_, id) => {
      decided.delete(id);
      void navigate(dreamComparisonPath(id));
    },
  });
  const verdict = useMutation({
    mutationFn: ({ id, body }: { id: number; body: DreamFeedbackInput; done: string }) =>
      api.request("PUT /api/plugins/dream/cards/{id}/verdict", {
        body,
        params: { id: String(id) },
      }),
    onSuccess: (_, { id, done }) => showUndo(done, () => undo.mutate(id)),
    onError: (_, { id }) => decided.delete(id),
  });
  return (card: DreamCard, next: DreamCard | undefined, body: DreamFeedbackInput, done: string) => {
    decided.add(card.id);
    void navigate(next ? dreamComparisonPath(next.id) : comparisonsPath, { replace: true });
    verdict.mutate({ id: card.id, body, done });
  };
}
