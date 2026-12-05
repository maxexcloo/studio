// The only place colours live: system colours on iOS and web.css tokens on the web, both following
// the system scheme (src/ui/palette).
import { palette } from "@/ui/palette";

export const colours = palette;

/** The filled primary: amber with a black label in both schemes. */
export const primary = { fill: "#FFB31A", label: "#000000" };

/** Surfaces that stay dark in both schemes, such as the Dream stage. */
export const stage = {
  background: "#000000",
  bar: "#151517",
  border: "rgba(255,255,255,0.1)",
  muted: "rgba(235,235,245,0.6)",
  text: "#FFFFFF",
};

/** Labels over media in both schemes: white on black at 72% (DESIGN.md media badge). */
export const mediaBadge = { fill: "rgba(0,0,0,0.72)", text: "#FFFFFF" };

/** Comfortable reading width for feeds and chats on wide screens. */
export const columnWidth = 760;

export { type } from "@/ui/textStyles";
