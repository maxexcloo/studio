import type { MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import type { ExternalAction } from "./external-viewer";

/**
 * One thing done with a browsed item, listed once for its viewer's bar and its menu, in one order:
 * the main action (Import, Install), making from it, saving it, then where it leads.
 */
export type Act = ExternalAction & {
  group: NonNullable<ExternalAction["group"]>;
  /** Its row in a menu where that differs, as Save's collections do. */
  row?: MenuItem;
};

/** The actions as a menu's rows, a divider between groups; `select` follows the main action and `rest` ends it. */
export const menuOf = (acts: Act[], select?: MenuItem, rest: MenuItem[] = []): MenuItem[] => [
  ...(["main", "make", "save", "browse"] as const).flatMap((g) => [
    ...group(
      acts
        .filter((a) => a.group === g)
        .map(
          (a) =>
            a.row ?? {
              label: a.label,
              icon: a.icon,
              disabled: a.busy,
              onSelect: () => void a.run(),
            },
        ),
    ),
    ...(g === "main" && select ? group([select]) : []),
  ]),
  ...group(rest),
];
