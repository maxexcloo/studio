import { ActionBarGroups, ActionBarSurface } from "../../ui/ActionBar";
import type { Action, ActionGroups } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { usePhone } from "../../ui/usePhone";

import classes from "./MediaViewer.module.css";

/** A viewer bar of the opening surface's own actions in place of the item's (Dream's verdicts). */
export interface ViewerActions {
  /** The bar's accessible name. */
  label: string;
  groups: ActionGroups;
  /** The actions named beside their icons. */
  labelled: string[];
  /** Keep every choice named and equally wide. */
  equal?: boolean;
}

/**
 * Ordinary item bars use icons alone on phones; equal vote bars keep their names. Controls stay
 * in sight by dropping the last names where they outgrow the bar, then wrapping if needed.
 */
export function ViewerActionGroups({ groups, labelled, equal }: Omit<ViewerActions, "label">) {
  const phone = usePhone();
  return (
    <ActionBarGroups
      groups={groups}
      labelled={labelled}
      fit={!equal}
      stacked={phone}
      equal={equal}
    />
  );
}

/** A comparison's Side by Side, which shows its sides together on desktop. */
export const sideBySideAction = (pressed: boolean, show: (shown: boolean) => void): Action => ({
  id: "side-by-side",
  label: "Side by Side",
  icon: icons.compareSideBySide,
  pressed,
  onClick: () => show(!pressed),
});

/** The dock of a surface's own actions, after any lead of the viewer's (Side by Side). */
export function SurfaceDock({ actions, lead }: { actions: ViewerActions; lead?: Action }) {
  return (
    <div className={classes.dock} data-chrome>
      <ActionBarSurface dock aria-label={actions.label} radius="lg">
        <ViewerActionGroups
          groups={lead ? [[lead], ...actions.groups] : actions.groups}
          labelled={[...actions.labelled, "side-by-side"]}
          equal={actions.equal}
        />
      </ActionBarSurface>
    </div>
  );
}
