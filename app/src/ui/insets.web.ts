import type { Insets } from "./types";

/** The web's bars sit in the flow, so scrollers need no inset. */
export const useInsets = (): Insets => ({ bottom: 0, top: 0 });
