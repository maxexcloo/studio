import { ArrowDownUp } from "lucide";

import { Button } from "./button";
import { Icon } from "./icon";
import { Menu, type MenuItem } from "./menu";
import { defaultRow } from "./menu-items";

/** A sort; `order` names its two directions, ascending first, where the menu offers both. */
export type SortChoice<T extends string> = { value: T; label: string; order?: [string, string] };

/**
 * Sort: choices in groups split by dividers and a check after the current one; given
 * `onDescending`, each choice is offered in both directions, such as Name A–Z and Name Z–A. Given
 * `fallback`, Use Default leads and the button shows while another sort is chosen.
 */
export function SortMenu<T extends string>(props: {
  groups: SortChoice<T>[][];
  value: T;
  onChange: (value: T) => void;
  descending?: boolean;
  onDescending?: (descending: boolean) => void;
  /** The sort Use Default goes back to. */
  fallback?: T;
  disabled?: boolean;
}) {
  const changed = () =>
    props.fallback !== undefined && (props.value !== props.fallback || !!props.descending);
  const reset = () => {
    props.onChange(props.fallback!);
    props.onDescending?.(false);
  };
  const items = (): MenuItem[] => [
    ...(props.fallback === undefined ? [] : [defaultRow(changed(), reset)]),
    ...props.groups.flatMap((group, g) =>
      group.flatMap((c, i) => {
        const first = { divider: (g > 0 || props.fallback !== undefined) && i === 0 };
        if (!props.onDescending)
          return [
            {
              ...first,
              label: c.label,
              checked: c.value === props.value,
              onSelect: () => props.onChange(c.value),
            },
          ];
        return (c.order ?? ["A–Z", "Z–A"]).map((direction, d) => ({
          ...(d === 0 ? first : {}),
          label: `${c.label} ${direction}`,
          checked: c.value === props.value && !!props.descending === (d === 1),
          onSelect: () => {
            props.onChange(c.value);
            props.onDescending!(d === 1);
          },
        }));
      }),
    ),
  ];
  return (
    <Menu
      label="Sort"
      items={items()}
      trigger={(p) => (
        <Button
          {...p}
          variant={changed() ? "secondary" : "ghost"}
          label="Sort"
          disabled={props.disabled}
        >
          <Icon of={ArrowDownUp} />
        </Button>
      )}
    />
  );
}
