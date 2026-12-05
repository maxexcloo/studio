import type { Action } from "@/ui/types";

/** iPhone has no viewer keys; the actions are on screen. */
export const useViewerKeys = (_keys: {
  actions: Action[];
  iterate: Action[];
  onPrompt: () => void;
}) => undefined;
