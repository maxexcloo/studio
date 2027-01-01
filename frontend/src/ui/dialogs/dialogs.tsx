// Dialogs opened from menus and actions: each asks for one thing and hands it to the action that
// asked. Their views (`dialogs-view.tsx`) load after the shell.
import { createSignal } from "solid-js";

import type { MenuItem } from "../menus/menu";

export type Ask = {
  title: string;
  label: string;
  action: string;
  placeholder?: string;
  initial?: string;
  /** The server's limit on the text, where it has one. */
  maxLength?: number;
  long?: boolean;
  /** Enter sends a long text and Shift+Enter makes a new line, where there is a keyboard. */
  enter?: boolean;
  hint?: string;
  /** The text may be left empty, as clearing it is the answer. */
  optional?: boolean;
  /** Why the text can't be used, such as a name already taken; shown under the field. */
  refuse?: (text: string) => string | undefined;
  run: (text: string) => void;
};
type ConfirmAction = {
  title: string;
  action: string;
  body: string;
  danger?: boolean;
  run: () => void;
};

export type Choose = {
  title: string;
  action: string;
  /** The choices in order, a section starting a heading and a divider an unheaded group, as in a menu. */
  options: {
    label: string;
    hint?: string;
    section?: string;
    divider?: boolean;
    /** Starts ticked. */
    picked?: boolean;
    run: () => void;
  }[];
  /** Takes the places of all those ticked at once, in place of running each. */
  together?: (at: number[]) => void;
};

const [ask, setAsk] = createSignal<Ask>();
const [asking, setAsking] = createSignal(false);
const [confirm, setConfirm] = createSignal<ConfirmAction>();
const [confirming, setConfirming] = createSignal(false);
const [choose, setChoose] = createSignal<Choose>();
const [choosing, setChoosing] = createSignal(false);
export {
  ask,
  asking,
  choose,
  choosing,
  confirm,
  confirming,
  setAsking,
  setChoosing,
  setConfirming,
};

/** Asks for a line or a paragraph of text, then runs the action with it. */
export const askText = (a: Ask) => {
  setAsk(() => a);
  setAsking(true);
};
/** A refusal for a name another of `names` has, in any case; `but` is the name being renamed. */
export const taken =
  (names: { name: string }[] | null | undefined, but?: string) => (name: string) =>
    names?.some((x) => x.name !== but && x.name.toLowerCase() === name.toLowerCase())
      ? `${name} is already used.`
      : undefined;

/** A consequential action's confirmation. */
export const confirmAction = (c: ConfirmAction) => {
  setConfirm(() => c);
  setConfirming(true);
};

/** Asks which of several choices to run, then runs each one ticked. */
export const chooseMany = (c: Choose) => {
  setChoose(() => c);
  setChoosing(true);
};

/**
 * Choose…, after a menu's rows: a dialog ticks any of them, in the menu's order and sections, then
 * runs each one ticked, or hands them all to `together`.
 */
export const chooseRows = <R extends MenuItem>(
  title: string,
  action: string,
  rows: R[],
  together?: (picked: R[]) => void,
): MenuItem => ({
  label: "Choose…",
  onSelect: () => {
    const usable = rows.filter((r) => r.onSelect && !r.disabled);
    chooseMany({
      title,
      action,
      options: usable.map((r) => ({
        label: r.label,
        hint: r.hint,
        section: r.section,
        divider: r.divider,
        run: r.onSelect!,
      })),
      together: together && ((at) => together(at.map((i) => usable[i]!))),
    });
  },
});
export const chooseModels = (action: string, rows: MenuItem[]) =>
  chooseRows("Choose Models", action, rows);
