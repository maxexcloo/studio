import { createContext, useContext } from "react";
import type { Kind } from "studio-web";

/** Switches the gallery, and with it the composer, to an output (the page's `onKindChange`). */
export const KindSwitch = createContext<(kind: Kind) => void>(() => {});
export const useKindSwitch = () => useContext(KindSwitch);
