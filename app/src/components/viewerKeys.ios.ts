import type { Action, ZoomLevel } from "@/ui/types";

/** iPhone has no viewer keys; the actions are on screen and zoom is pinch and double tap. */
export const useViewerKeys = (_keys: {
  actions: Action[];
  iterate: Action[];
  onPrompt: () => void;
  onZoom: (level: ZoomLevel) => void;
}) => undefined;
