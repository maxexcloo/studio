import type { JSX } from "@solidjs/web";

import type { MenuItem } from "./menu";

/** A setting's submenu of choices, which stays open as one is picked, its row hinting the choice. */
export const choice = <T>(
  label: string,
  icon: JSX.Element,
  options: { label: string; value: T; disabled?: boolean; section?: string }[],
  current: T,
  set: (value: T) => void,
): MenuItem => ({
  label,
  icon,
  hint: options.find((o) => o.value === current)?.label,
  items: options.map((o) => ({
    section: o.section,
    label: o.label,
    checked: o.value === current,
    disabled: o.disabled,
    keepOpen: true,
    onSelect: () => set(o.value),
  })),
});

/** Use Default, a menu's first row: it puts every choice back, greyed while none differs. */
export const defaultRow = (changed: boolean, reset: () => void): MenuItem => ({
  label: "Use Default",
  disabled: !changed,
  onSelect: reset,
});

/** Rows that start a group of their own, after a divider. */
export const group = (items: MenuItem[]): MenuItem[] =>
  items.map((x, i) => (i ? x : { ...x, divider: true }));

/** A–Z by label or name; a greyed status line, such as Loading…, stays last. */
export const byLabel = <
  T extends {
    label?: string;
    name?: string;
    disabled?: boolean;
    onSelect?: unknown;
    items?: unknown;
  },
>(
  list: T[],
) => {
  const key = (x: T) => x.label ?? x.name ?? "";
  const status = (x: T) => !!x.disabled && !x.onSelect && !x.items;
  return [...list].sort(
    (a, b) => Number(status(a)) - Number(status(b)) || key(a).localeCompare(key(b)),
  );
};

const rank = (f: string) => (f === "Cloud" ? 2 : f === "Other" ? 1 : 0);
/** Model families A–Z, then Other and Cloud, as every model picker lists them. */
export const familyOrder = (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b);

/**
 * Models under their families' headings, even a lone family: families A–Z, then Other and Cloud, as
 * every model picker lists them; `first` puts one family ahead, such as the one a model replaces.
 */
export const byFamily = <T extends { name: string; family: string }, R extends object>(
  list: T[],
  item: (x: T) => R,
  first?: string,
): (R & { section?: string })[] => {
  const sorted = [...list].sort(
    (a, b) =>
      Number(b.family === first) - Number(a.family === first) ||
      familyOrder(a.family, b.family) ||
      a.name.localeCompare(b.name),
  );
  return sorted.map((x, i) => ({
    ...item(x),
    section: x.family !== sorted[i - 1]?.family ? x.family : undefined,
  }));
};
