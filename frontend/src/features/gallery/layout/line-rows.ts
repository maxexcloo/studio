import { createSignal } from "solid-js";

import { theme } from "../../../theme/presets";

/** Bumped once the web fonts load, as lines measured before then used a fallback's widths. */
export const [fonts, setFonts] = createSignal(0);
void document.fonts.ready.then(() => setFonts(1));
let measure: CanvasRenderingContext2D | null | undefined;
/** Lines measured in the font as it is, emptied once it holds a few galleries' worth. */
const measured = new Map<string, number>();
const MEASURED = 4000;
/** What the canvas's font was last read for, and that font's space. */
let set = "",
  space = 0;

/** How many rows a differences line wraps to across a tile `width` wide, breaking as its text does. */
export function lineRows(line: string, width: number) {
  measure ??= document.createElement("canvas").getContext("2d");
  if (!measure) return 1;
  const setting = `${fonts()} ${theme.size}`;
  if (set !== setting) {
    // Reading a computed style can force one, so it is read once per setting rather than per line.
    const root = getComputedStyle(document.documentElement);
    measure.font = `${parseFloat(root.getPropertyValue("--text-xs")) * parseFloat(root.fontSize)}px ${root.fontFamily}`;
    space = measure.measureText(" ").width;
    set = setting;
    measured.clear();
  }
  const key = `${width} ${line}`;
  let rows = measured.get(key);
  if (rows) return rows;
  // Less the line's own padding inside its tile (px-1.5).
  const room = width - 12;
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
  if (measured.size >= MEASURED) measured.clear();
  measured.set(key, rows);
  return rows;
}
