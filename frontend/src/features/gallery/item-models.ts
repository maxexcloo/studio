import { firstReady, modelState } from "../../data/models";
import type { MediaModel } from "../../queries/models";

/**
 * The editor an edit runs on when none is chosen: one of the source's family, where its LoRAs carry
 * over, else the first ready.
 */
export const automaticEditor = (editors: MediaModel[], family: string | undefined) =>
  firstReady(editors.filter((x) => family && x.family === family)) ?? firstReady(editors);

/**
 * The video model an item animates on when none is chosen: a clip continues on its own while that
 * can run, else the first ready. A cloud model runs only when a person picks it.
 */
export const automaticVideo = (list: MediaModel[], model: string) =>
  list.find((x) => x.id === model && !x.cloud && modelState(x.state)[1] !== "Unavailable") ??
  firstReady(list);
