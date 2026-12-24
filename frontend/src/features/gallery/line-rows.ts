import { createSignal } from "solid-js";

import { theme } from "../../theme/presets";

/** Bumped once the web fonts load, as lines measured before then used a fallback's widths. */
export const [fonts, setFonts] = createSignal(0);
void document.fonts.ready.then(() => setFonts(1));
let measure: CanvasRenderingContext2D | null | undefined;
const measured = new Map<string, number>();

/** How many rows a Differences line wraps to across a tile `width` wide, breaking as its text does. */
export function lineRows(line: string, width: number) {
  measure ??= document.createElement("canvas").getContext("2d");
  if (!measure) return 1;
  const key = `${fonts()} ${theme.size} ${width} ${line}`;
  let rows = measured.get(key);
  if (rows) return rows;
  const root = getComputedStyle(document.documentElement);
  measure.font = `${parseFloat(root.getPropertyValue("--text-xs")) * parseFloat(root.fontSize)}px ${root.fontFamily}`;
  // Less the line's own padding inside its tile (px-1.5).
  const room = width - 12,
    space = measure.measureText(" ").width;
  rows = 1;
  let used = 0;
  for (const word of line.split(" ")) {
    let w = measure.measureText(word).width;
    if (used && used + space + w <= room) {
      used += space + w;
      continue;
    }
    if (used) rows++;
    // A word wider than the line breaks anywhere.
    for (; w > room; w -= room) rows++;
    used = w;
  }
  measured.set(key, rows);
  return rows;
}
