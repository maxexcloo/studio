import { metaLine } from "../gallery/MediaDetailsRows";
import type { Heading } from "../gallery/ViewerChrome";
import { type MediaPicture, mediaTitle } from "../gallery/ViewerPicture";
import type { Profile } from "../generation/composer/models";

/** How a card's header and Details name a result, with the variant a comparison side tries. */
export const resultHeading = (
  { media, duration }: MediaPicture,
  profiles: Profile[],
  variant?: string,
): Heading => ({
  title: mediaTitle(media),
  at: media.createdAt,
  meta: [variant, metaLine(media, profiles)].filter(Boolean).join(" · "),
  duration,
});
