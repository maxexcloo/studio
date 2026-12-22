import { flung, type Drag } from "../../lib/drag";

/** Where a judged card leaves: right Accept (or Skip), left Dislike, down Like. */
export type Fling = "right" | "left" | "down";

/** How far a drag goes before letting go commits it. */
export const FAR = 110;

/** The way a drag leans: its larger offset decides. */
export const lean = (x: number, y: number): Fling | "up" =>
  Math.abs(y) > Math.abs(x) ? (y < 0 ? "up" : "down") : x < 0 ? "left" : "right";

/**
 * What letting go of a drag does: the way it leans decides, and it commits that way once dragged
 * past `FAR` or flicked; up opens the details at half the distance. Anything less springs back.
 */
export function release({ x, y, vx, vy }: Pick<Drag, "x" | "y" | "vx" | "vy">) {
  const to = lean(x, y);
  if (to === "up") return flung(y, vy, FAR / 2) ? "details" : undefined;
  return flung(to === "down" ? y : x, to === "down" ? vy : vx, FAR) ? to : undefined;
}
