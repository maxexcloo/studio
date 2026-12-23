import type { JSX } from "@solidjs/web";

import type { StudioRequest } from "../../api/types.gen";
import { useEstimate } from "../../queries/composer";
import { variantCount } from "./compare";
import { draft } from "./draft";

/** "≈ 25 s · 2 Credits" before spending, handed to what shows it. */
export function Estimate(props: {
  job: StudioRequest<"POST /api/estimate">;
  children: (text: () => string) => JSX.Element;
}) {
  const estimate = useEstimate(() => props.job);
  const text = () => {
    const e = estimate.isSuccess ? estimate.data : undefined;
    if (!e) return "";
    const c = draft().compare,
      n = c ? variantCount(c) : 1,
      // The run's own time, after what is ahead of it.
      s = e.seconds ? e.seconds * n + (e.wait ?? 0) : 0;
    return [
      s && `≈ ${s < 90 ? `${Math.max(1, Math.round(s))} s` : `${Math.round(s / 60)} min`}`,
      e.credits && `${e.credits * n} Credits`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return <>{props.children(text)}</>;
}
