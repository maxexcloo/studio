import type { Action } from "./types";

/** Menus list the safe actions, then a divider and the destructive ones last. */
export const splitActions = (actions: Action[]) => ({
  risky: actions.filter((action) => action.destructive),
  safe: actions.filter((action) => !action.destructive),
});

/** Consecutive actions grouped under their section titles, in order; untitled ones lead. */
export function sections(actions: Action[]) {
  const groups: { actions: Action[]; title?: string }[] = [];
  for (const action of actions) {
    const last = groups.at(-1);
    if (last && last.title === action.section) last.actions.push(action);
    else groups.push({ actions: [action], ...(action.section ? { title: action.section } : {}) });
  }
  return groups;
}
