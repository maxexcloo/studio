import type { JSX } from "@solidjs/web";

import type { LibraryTemplate } from "../../api/types.gen";
import type { MenuItem } from "../../ui/menu";

/** Library templates A–Z: ungrouped ones as rows, the rest in a submenu per group. */
export function templateGroups(
  styles: LibraryTemplate[],
  run: (s: LibraryTemplate) => void,
): MenuItem[] {
  const row = (s: LibraryTemplate): MenuItem => ({ label: s.name, onSelect: () => run(s) });
  const groups = new Map<string, LibraryTemplate[]>();
  for (const s of styles) if (s.group) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  return byLabel([
    ...styles.filter((s) => !s.group).map(row),
    ...[...groups].map(([label, list]) => ({ label, items: byLabel(list).map(row) })),
  ]);
}

/** A setting's submenu of choices, which stays open as one is picked, its row hinting the choice. */
export const choice = <T>(
  label: string,
  icon: JSX.Element,
  options: { label: string; value: T; disabled?: boolean }[],
  current: T,
  set: (value: T) => void,
): MenuItem => ({
  label,
  icon,
  hint: options.find((o) => o.value === current)?.label,
  items: options.map((o) => ({
    label: o.label,
    checked: o.value === current,
    disabled: o.disabled,
    keepOpen: true,
    onSelect: () => set(o.value),
  })),
});

/**
 * A create menu's body, the same in every one: the Library's templates, then the assistant's
 * suggestions, each a labelled section when it has rows, ending with Refresh and the menu's own
 * Custom… together.
 */
export const ideaSections = (
  templates: MenuItem[],
  ideas: { options: MenuItem[]; refresh: MenuItem[] },
  custom: MenuItem,
): MenuItem[] => [
  ...section("Templates", byLabel(templates)),
  ...section("Suggestions", [...byLabel(ideas.options), ...ideas.refresh]),
  { ...custom, divider: !ideas.refresh.length },
];
const section = (label: string, items: MenuItem[]): MenuItem[] =>
  items.map((x, i) => (i ? x : { ...x, section: label }));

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

/** Whether a change template may run for an action; one naming no actions allows both. */
export const allows = (s: LibraryTemplate, action: "edit" | "recreate") =>
  !s.actions?.length || s.actions.includes(action);
