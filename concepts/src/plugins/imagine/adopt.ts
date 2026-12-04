import type { Host } from "@/core";
import type { MediaItem } from "@/media/catalogue";

import { adopt } from "./jobs";

/** Brings a Gallery item into Imagine, at the top of the work, ready to iterate on. */
export default function iterateHere(item: MediaItem, { go }: Host) {
  adopt(item);
  go("imagine");
}
