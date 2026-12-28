import { useQuery } from "@tanstack/solid-query";

import { dreamQueries } from "../../../data/plugins/dream/queries";
import { count } from "../../../lib/format";

/** A figure as an estimate gives it: to the nearest five once past twenty. */
const near = (n: number) => (n > 20 ? Math.round(n / 5) * 5 : n);

/** About how much Dream makes in a day's hours, and whether Upkeep's work goes first in them. */
export function DreamEstimate(props: { hours?: string }) {
  const estimate = useQuery(() => dreamQueries.estimate(props.hours));
  const line = () => {
    const e = estimate.data;
    if (!e) return undefined;
    const made = !e.accounts
      ? "Dream is paused for everyone."
      : e.known
        ? `About ${count(near(e.images), "image")} and ${count(near(e.videos), "video")} a day.`
        : "An estimate shows once Dream has made more.";
    return e.upkeep ? `${made} Upkeep goes first where their hours meet.` : made;
  };
  return <>{line()}</>;
}
