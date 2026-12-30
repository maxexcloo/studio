import { useQuery } from "@tanstack/solid-query";

import { useQueueState } from "../../../queries/jobs/jobs";
import { deckQueries } from "../../dream/queries/deck";
import { outcome } from "./dream-hours";

/**
 * What Hours sets (`hint`), then what comes of it once that is known: an administrator's pause, no
 * account with Dream on, or about how much Dream makes in a day's hours.
 */
export function DreamEstimate(props: { hours?: string; hint: string }) {
  const estimate = useQuery(() => deckQueries.estimate(props.hours));
  const queue = useQueueState();
  return (
    <>{[props.hint, outcome(estimate.data, !!queue.data?.dreamHeld)].filter(Boolean).join(" ")}</>
  );
}
