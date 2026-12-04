import { createContext, use } from "react";

/** Whether the enclosing Pager pane is the current one; always true outside a Pager. */
export const PaneContext = createContext(true);

/** Keyboard shortcuts and playback inside a space act only while it is the current space. */
export function useCurrentPane() {
  return use(PaneContext);
}
