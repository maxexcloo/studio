import { desktop, standalone, touchOnly } from "../../lib/viewport";
import type { ViewportInfo } from "./problem-context";

/** The window a problem report describes. */
export const currentViewport = (): ViewportInfo => ({
  desktop: desktop(),
  dpr: window.devicePixelRatio,
  height: window.innerHeight,
  standalone,
  touchOnly,
  width: window.innerWidth,
});
