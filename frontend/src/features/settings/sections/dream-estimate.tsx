import { useQuery } from "@tanstack/solid-query";

import { dreamQueries } from "../../../data/plugins/dream/queries";
import { count } from "../../../lib/format";

/** A figure as an estimate gives it: to the nearest five once past twenty. */
const near = (n: number) => (n > 20 ? Math.round(n / 5) * 5 : n);

/** About how much Dream makes in a day's hours, or `hint` until that is known. */
export function DreamEstimate(props: { hours?: string; hint: string }) {
  const estimate = useQuery(() => dreamQueries.estimate(props.hours));
  const line = () => {
    const e = estimate.data;
    if (!e) return props.hint;
    return !e.accounts
      ? "Paused for everyone."
      : e.known
        ? `About ${count(near(e.images), "image")} and ${count(near(e.videos), "video")} a day.`
        : "An estimate shows once Dream has made more.";
  };
  return <>{line()}</>;
}
