import type { JSX } from "@solidjs/web";

import { collate } from "../lib/sort";
import type { MenuItem } from "./menu";

/** A setting's submenu of choices, which stays open as one is picked, its row hinting the choice. */
export const choice = <T>(
  label: string,
  icon: JSX.Element,
  options: { label: string; value: T; disabled?: boolean; section?: string; icon?: JSX.Element }[],
  current: T,
  set: (value: T) => void,
): MenuItem => ({
  label,
  icon,
  hint: options.find((o) => o.value === current)?.label,
  items: options.map((o) => ({
    section: o.section,
    label: o.label,
    icon: o.icon,
    checked: o.value === current,
    disabled: o.disabled,
    keepOpen: true,
    onSelect: () => set(o.value),
  })),
});

/** Rows that start a group of their own, after a divider. */
export const group = (items: MenuItem[]): MenuItem[] =>
  items.map((x, i) => (i ? x : { ...x, divider: true }));

/** Each section's red rows moved to its foot, whichever row opens the section. */
export const redLast = (items: MenuItem[]): MenuItem[] => {
  const sections: MenuItem[][] = [];
  for (const m of items)
    if (m.divider || m.section || !sections.length) sections.push([m]);
    else sections.at(-1)!.push(m);
  return sections.flatMap((list) => {
    const [head] = list;
    if (!list.some((m, i) => m.danger && list.slice(i).some((n) => !n.danger))) return list;
    return [...list.filter((m) => !m.danger), ...list.filter((m) => m.danger)].map((m, i) =>
      i && m !== head
        ? m
        : { ...m, divider: i ? undefined : head!.divider, section: i ? undefined : head!.section },
    );
  });
};

/**
 * A–Z by label or name, or by `slot` where the label changes as it is used, so its row never moves; a greyed status line, such as Loading…, stays last.
 */
export const byLabel = <
  T extends {
    label?: string;
    name?: string;
    slot?: string;
    disabled?: boolean;
    onSelect?: unknown;
    items?: unknown;
  },
>(
  list: T[],
) => {
  const key = (x: T) => x.slot ?? x.label ?? x.name ?? "";
  const status = (x: T) => !!x.disabled && !x.onSelect && !x.items;
  return [...list].sort((a, b) => Number(status(a)) - Number(status(b)) || collate(key(a), key(b)));
};

const rank = (f: string) => (f === "Cloud" ? 2 : f === "Other" ? 1 : 0);
/** Model families A–Z, then Other and Cloud, as every model picker lists them. */
export const familyOrder = (a: string, b: string) => rank(a) - rank(b) || collate(a, b);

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
      collate(a.name, b.name),
  );
  return sorted.map((x, i) => ({
    ...item(x),
    section: x.family !== sorted[i - 1]?.family ? x.family : undefined,
  }));
};

/** The action a menu of one row comes to: a row with its own icon that only runs, not a choice or a place to put something. */
export const loneAction = (items: MenuItem[] | (() => MenuItem[])) => {
  if (typeof items === "function" || items.length !== 1) return;
  const item = items[0]!;
  const acts = item.icon && item.onSelect && !item.items && !item.toggle;
  return acts && item.checked === undefined ? item : undefined;
};
