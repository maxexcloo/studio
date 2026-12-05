import type { Action } from "./types";

/** Menus list the safe actions, then a divider and the destructive ones last. */
export const splitActions = (actions: Action[]) => ({
  risky: actions.filter((action) => action.destructive),
  safe: actions.filter((action) => !action.destructive),
});
