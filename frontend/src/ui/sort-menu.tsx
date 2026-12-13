import { ArrowDownUp } from "lucide";

import { Button } from "./button";
import { Icon } from "./icon";
import { Menu, type MenuItem } from "./menu";

/** A sort; `order` names its two directions, ascending first, where the menu offers Order. */
export type SortChoice<T extends string> = { value: T; label: string; order?: [string, string] };

/**
 * Sort: choices in groups split by dividers, a check after the current one and, given
 * `onDescending`, an Order group naming the current sort's two directions.
 */
export function SortMenu<T extends string>(props: {
  groups: SortChoice<T>[][];
  value: T;
  onChange: (value: T) => void;
  descending?: boolean;
  onDescending?: (descending: boolean) => void;
  disabled?: boolean;
}) {
  const current = () => props.groups.flat().find((c) => c.value === props.value);
  const items = (): MenuItem[] => {
    const ordered = !!props.onDescending;
    const choices = props.groups.flatMap((group, g) =>
      group.map((c, i) => ({
        label: c.label,
        section: ordered && g === 0 && i === 0 ? "Sort By" : undefined,
        divider: g > 0 && i === 0,
        checked: c.value === props.value,
        onSelect: () => props.onChange(c.value),
      })),
    );
    if (!ordered) return choices;
    const [up, down] = current()?.order ?? ["Ascending", "Descending"];
    return [
      ...choices,
      ...[up, down].map((label, i) => ({
        label,
        section: i === 0 ? "Order" : undefined,
        checked: !!props.descending === (i === 1),
        onSelect: () => props.onDescending!(i === 1),
      })),
    ];
  };
  return (
    <Menu
      label="Sort"
      items={items()}
      trigger={(p) => (
        <Button {...p} variant="ghost" label="Sort" disabled={props.disabled}>
          <Icon of={ArrowDownUp} />
        </Button>
      )}
    />
  );
}
