import { createSignal } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";

// Kept mounted with the last item, so the dialog plays its exit.
export const [reported, setReported] = createSignal<StoreMedia>();
export const [reporting, setReporting] = createSignal(false);
/** Opens Report for an item: reasons that fix and rerun, and Inspect Image. */
export const openReport = (m: StoreMedia) => {
  setReported(m);
  setReporting(true);
};
