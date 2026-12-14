import type { JSX } from "@solidjs/web";

import type { LibraryStyle } from "../../api/types.gen";
import type { MenuItem } from "../../ui/menu";

/** Reads a query's data only once it has some, so menus never wait on it. */
export const ready = <T>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/** Library styles in submenus by group (General for ungrouped ones), groups and styles A–Z. */
export function templateGroups(styles: LibraryStyle[], run: (s: LibraryStyle) => void): MenuItem[] {
  const groups = new Map<string, LibraryStyle[]>();
  for (const s of [...styles].sort((a, b) => a.name.localeCompare(b.name)))
    groups.set(s.group ?? "General", [...(groups.get(s.group ?? "General") ?? []), s]);
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, list]) => ({
      label,
      items: list.map((s) => ({ label: s.name, onSelect: () => run(s) })),
    }));
}

/** A setting's submenu of choices, which stays open as one is picked. */
export const choice = <T>(
  label: string,
  icon: JSX.Element,
  options: { label: string; value: T; disabled?: boolean }[],
  current: T,
  set: (value: T) => void,
): MenuItem => ({
  label,
  icon,
  items: options.map((o) => ({
    label: o.label,
    checked: o.value === current,
    disabled: o.disabled,
    keepOpen: true,
    onSelect: () => set(o.value),
  })),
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

/** Whether a change template may run for an action; one naming no actions allows both. */
export const allows = (s: LibraryStyle, action: "edit" | "recreate") =>
  !s.actions?.length || s.actions.includes(action);
