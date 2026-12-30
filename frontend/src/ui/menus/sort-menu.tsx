import { ArrowDownUp } from "lucide";

import { collate } from "../../lib/lists/sort";
import { Button } from "../buttons/button";
import { Icon } from "../marks/icon";
import { Menu, type MenuItem } from "./menu";

/**
 * A sort; `order` labels its two directions, the usual first, where the menu offers both (`Name A–Z`
 * and `Name Z–A` unless given).
 */
export type SortChoice<T extends string> = {
  value: T;
  label: string;
  /** What it puts first, where its name alone doesn't say. */
  description?: string;
  order?: [string, string];
};

/** A Sort menu's groups: the usual sort's first, then the rest A–Z by their first row, and Shuffle, which has no opposite, last. */
export const sortGroups = <C extends { value: string; label: string; order?: [string, string] }>(
  groups: C[][],
  usual?: string,
) => {
  const head = (g: C[]) => g[0]!.order?.[0] ?? g[0]!.label;
  const shuffles = (g: C[]) => +(g.length === 1 && g[0]!.label === "Shuffle");
  const leads = (g: C[]) => +g.some((c) => c.value === usual);
  return groups
    .filter((g) => g.length)
    .sort((a, b) => shuffles(a) - shuffles(b) || leads(b) - leads(a) || collate(head(a), head(b)));
};

/**
 * Sort: choices in groups split by dividers and a check after the current one; given
 * `onDescending`, each choice is offered in both directions, such as Name A–Z and Name Z–A. Given
 * `fallback`, its group comes first, the rest A–Z and Shuffle last; the button stays plain whatever is chosen, and a sort has no
 * Use Default. Browse's sorts, which rank over a time, are its own (`features/browse/sort.tsx`).
 */
export function SortMenu<T extends string>(props: {
  groups: SortChoice<T>[][];
  value: T;
  onChange: (value: T) => void;
  descending?: boolean;
  onDescending?: (descending: boolean) => void;
  /** The usual sort, whose group leads the menu. */
  fallback?: T;
  disabled?: boolean;
}) {
  const sorts = (): MenuItem[] =>
    sortGroups(props.groups, props.fallback).flatMap((group, g) =>
      group.flatMap((c, i): MenuItem[] => {
        const first = { divider: g > 0 && i === 0 };
        if (!props.onDescending)
          return [
            {
              ...first,
              label: c.label,
              description: c.description,
              checked: c.value === props.value,
              onSelect: () => props.onChange(c.value),
            },
          ];
        return (c.order ?? [`${c.label} A–Z`, `${c.label} Z–A`]).map((label, d) => ({
          ...(d === 0 ? first : {}),
          label,
          checked: c.value === props.value && !!props.descending === (d === 1),
          onSelect: () => {
            props.onChange(c.value);
            props.onDescending!(d === 1);
          },
        }));
      }),
    );
  return (
    <Menu
      label="Sort"
      items={sorts()}
      trigger={(p) => (
        <Button {...p} variant="ghost" label="Sort" disabled={props.disabled}>
          <Icon of={ArrowDownUp} />
        </Button>
      )}
    />
  );
}
