import type { MediaItem } from "../../../shared/media";
import { mediaTitle, videoDuration } from "../gallery/mediaLabels";
import type { Heading } from "../gallery/ViewerChrome";

/** How the viewer header and Details name a Dream or comparison result. */
export function resultHeading(item: MediaItem, variant?: string): Heading {
  const at = item.createdAt ? Date.parse(item.createdAt) : NaN;
  return {
    title: mediaTitle(item),
    ...(Number.isFinite(at) && { at }),
    meta: [variant, item.model, item.width && item.height ? `${item.width} × ${item.height}` : ""]
      .filter(Boolean)
      .join(" · "),
    duration: videoDuration(item),
  };
}
