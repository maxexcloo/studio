import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/** One media or selection action, shown as a menu item or an action bar control. */
export interface Action {
  id: string;
  /** The menu label. Bar controls omit its trailing ellipsis. */
  label: string;
  /** One short line under its menu label, for what the label can't say (why it can't run). */
  description?: string;
  /** Every bar action has one; a menu option may go without (a suggested change). */
  icon?: LucideIcon;
  /** A marker after a menu label, such as an uncensored template's flame. */
  marker?: LucideIcon;
  /**
   * A bar's main choice, such as Dream's Dislike and Like: when labelled, a full-size round button in
   * this variant, at the bar's ends around the smaller icons.
   */
  emphasis?: "default" | "filled";
  /** A toggled-on action (Like): a filled icon, pressed state and the primary colour in bars. */
  pressed?: boolean;
  /** An on/off option: a checked menu item (Show Upscale), or with `keepOpen` a switch row. */
  checked?: boolean;
  /** The choice in a single-selection submenu. */
  selected?: boolean;
  color?: "red";
  disabled?: boolean;
  /** Its work is running: the action greys out until it finishes. */
  loading?: boolean;
  /** What its running work is doing, shown on its bar control while `loading` (Writing Motion Prompt…). */
  working?: string;
  /** Anchor attributes make the action a link (downloads). */
  link?: { href?: string; download?: string | boolean };
  onClick?: () => void;
  /** The menu stays open for actions that finish in place. */
  keepOpen?: boolean;
  /**
   * Its options: a click opens them. The first is its usual action,
   * so a control with options has no click of its own.
   */
  menu?: ActionGroups;
  /** A setting between a few values (Cloud or Local), a segmented control in menus. */
  choice?: {
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  };
  /** Names its group in menus (Templates, Suggestions) rather than acting. */
  heading?: boolean;
  /** Runs as its options show, so they load only when wanted (an item's suggestions). */
  onOpen?: () => void;
  /** An observer mounted only while this option is visible. */
  whenShown?: ReactNode;
}
/** Groups are separated by dividers, in menus and bars alike. */
export type ActionGroups = Action[][];

export const shown = (groups: ActionGroups) => groups.filter((group) => group.length > 0);
export const hasOptions = (action: Action) => Boolean(action.menu && shown(action.menu).length);

/** The action with this id in the groups or any of their options, for keyboard shortcuts. */
export function findAction(groups: ActionGroups, id: string): Action | undefined {
  for (const action of groups.flat()) {
    if (action.id === id) return action;
    const nested = action.menu && findAction(action.menu, id);
    if (nested) return nested;
  }
}

/**
 * A menu's setting rather than an action: a segmented choice, or an on/off option that keeps the
 * menu open (Review Prompt, Face Detail).
 */
export const isSetting = (action: Action) =>
  Boolean(
    action.choice ||
    (action.keepOpen && action.checked !== undefined) ||
    action.menu?.some((group) => group.some((option) => option.selected !== undefined)),
  );

/** What clicking the action does: its own click, or with options the first that isn't a setting. */
export const usualAction = (action: Action): Action | undefined =>
  action.menu ? action.menu.flat().find((option) => !isSetting(option) && !option.heading) : action;
