import type { GalleryStatus } from "studio-web/types";

import { plural } from "../../ui/plural";

/** How many items still wait for a caption or vector, counting only the passes Studio runs. */
export const upkeepLeft = (status: GalleryStatus) =>
  Math.max(status.captionsOn ? status.captions : 0, status.vectorsOn ? status.vectors : 0);

/** "1,204 to describe · next run 01:00 · 3 items couldn't be described". */
export function upkeepSummary(status: GalleryStatus) {
  const left = upkeepLeft(status);
  return [
    left ? `${left.toLocaleString()} to describe` : "Every item is described",
    left > 0 &&
      status.captionsOn &&
      status.captions > 0 &&
      status.nextRun &&
      `next run ${clock(status.nextRun)}`,
    status.failed > 0 && `${plural(status.failed, "item")} couldn't be described`,
  ]
    .filter(Boolean)
    .join(" · ");
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
