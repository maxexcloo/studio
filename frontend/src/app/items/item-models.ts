import { canRun, firstReady } from "../../data/models/models";
import type { MediaModel } from "../../queries/models/models";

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
  list.find((x) => x.id === model && !x.cloud && canRun(x)) ?? firstReady(list);

/**
 * The row of a Model menu that stands for the model an item runs on, `id`: the class or model
 * `named` by whoever chose it, else Fast or Quality where that is what one comes to, else its own.
 */
export const modelRow = (classes: MediaModel[], id: string, named: string | undefined) => {
  if (named === id) return id;
  const same = classes.filter((c) => c.comesTo === id);
  return (same.find((c) => c.id === named) ?? same[0])?.id ?? id;
};
