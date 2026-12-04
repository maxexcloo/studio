import type { Host } from "@/core";
import type { MediaItem } from "@/media/catalogue";
import { adoptJob } from "@/media/jobs";

import { requestFocus } from "./session";

/** Brings a Gallery item into Imagine, at the top of the work, ready to iterate on. */
export default function iterateHere(item: MediaItem, { go }: Host) {
  requestFocus(`${adoptJob(item)}/0`);
  go("imagine");
}
