import type { JSX } from "@solidjs/web";

import type { StudioRequest } from "../../api/types.gen";
import { useEstimate } from "../../queries/composer";
import { variantCount } from "./compare";
import { draft } from "./draft";

/** "≈ 25 s · 2 Credits" before spending, handed to what shows it. */
export function Estimate(props: {
  job: StudioRequest<"POST /api/estimate">;
  /** How many images a cloud model makes, each charged and made beside the others. */
  count?: number;
  children: (text: () => string) => JSX.Element;
}) {
  const estimate = useEstimate(() => props.job);
  const text = () => {
    const e = estimate.isSuccess ? estimate.data : undefined;
    if (!e) return "";
    const c = draft().compare,
      n = c ? variantCount(c) : 1,
      s = (e.seconds ?? 0) * n;
    return [
      s && `≈ ${s < 90 ? `${s} s` : `${Math.round(s / 60)} min`}`,
      e.credits && `${e.credits * n * (props.count ?? 1)} Credits`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return <>{props.children(text)}</>;
}
