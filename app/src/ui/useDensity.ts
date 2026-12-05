import { useState } from "react";

import { useDensityRange } from "./density";
import type { Density } from "./types";

/** The grid's columns, which the toolbar's density control or a pinch changes. */
export function useDensity(): Density {
  const { fallback, max, min } = useDensityRange();
  const [chosen, setChosen] = useState<number>();
  return { max, min, onChange: setChosen, value: Math.min(max, Math.max(min, chosen ?? fallback)) };
}
