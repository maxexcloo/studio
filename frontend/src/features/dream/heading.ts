import type { Profile } from "studio-web";

import { metaLine } from "../gallery/MediaDetailsRows";
import type { Heading } from "../gallery/ViewerChrome";
import { type MediaPicture, mediaTitle } from "../gallery/ViewerPicture";

/** How a card's header and Details name a result. */
export const resultHeading = ({ media, duration }: MediaPicture, profiles: Profile[]): Heading => ({
  title: mediaTitle(media),
  at: media.createdAt,
  meta: metaLine(media, profiles),
  duration,
});
