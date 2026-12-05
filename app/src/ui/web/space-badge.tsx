// A space's attention marks: a count or dot at the icon's corner, and its icon tone.
import { cn } from "cn";

import type { Badge, Tone } from "../types";

export const toneText: Record<Tone, string> = { bad: "text-bad", ok: "text-ok", warn: "text-warn" };

/** "Dream, 3 new" for assistive technology. */
export const badgeLabel = (label: string, badge?: Badge) =>
  badge === undefined ? label : badge === "dot" ? `${label}, new` : `${label}, ${badge} new`;

export function SpaceBadge({ badge }: { badge?: Badge }) {
  if (badge === undefined || badge === 0) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute top-0.5 right-0.5 rounded-full bg-primary text-[10px] leading-4 font-semibold text-primary-foreground tabular-nums",
        badge === "dot" ? "size-2" : "h-4 min-w-4 px-1 text-center",
      )}
    >
      {badge === "dot" ? null : badge > 99 ? "99+" : badge}
    </span>
  );
}
