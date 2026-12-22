import type { JSX } from "@solidjs/web";

import type { StudioRequest } from "../../api/types.gen";
import { useEstimate } from "../../queries/composer";
import { variantCount } from "./compare";
import { draft } from "./draft";

/** "≈ 25 s · 2 Credits" before spending, handed to what shows it. */
export function Estimate(props: {
  job: StudioRequest<"POST /api/estimate">;
  /** How many such jobs the run sends, where it sends several. */
  runs?: number;
  children: (text: () => string) => JSX.Element;
}) {
  const estimate = useEstimate(() => props.job);
  const text = () => {
    const e = estimate.isSuccess ? estimate.data : undefined;
    if (!e) return "";
    const c = draft().compare,
      n = c ? variantCount(c) : (props.runs ?? 1),
      s = (e.seconds ?? 0) * n;
    return [
      s && `≈ ${s < 90 ? `${s} s` : `${Math.round(s / 60)} min`}`,
      e.credits && `${e.credits * n} Credits`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return <>{props.children(text)}</>;
}
