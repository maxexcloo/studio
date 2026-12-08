import type { GalleryStatus } from "studio-web/types";

import { plural } from "../../ui/plural";

/** How many items still wait for a caption or vector, counting only the passes Studio runs. */
export const upkeepLeft = (status: GalleryStatus) =>
  Math.max(status.captionsOn ? status.captions : 0, status.vectorsOn ? status.vectors : 0);

/** "1,204 need describing · 3 items couldn't be described". */
export function upkeepSummary(status: GalleryStatus) {
  const left = upkeepLeft(status);
  return [
    left ? `${left.toLocaleString()} need describing` : "Every item is described",
    status.failed > 0 && `${plural(status.failed, "item")} couldn't be described`,
  ]
    .filter(Boolean)
    .join(" · ");
}
