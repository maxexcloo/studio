import { ArrowDownUp } from "lucide";
import { Show } from "solid-js";

import { Button } from "./button";
import { Icon } from "./icon";
import { Menu, type MenuItem } from "./menu";

/** A sort; `order` names its two directions, ascending first, where the menu offers both. */
export type SortChoice<T extends string> = {
  value: T;
  label: string;
  order?: [string, string];
};

/**
 * Sort: choices in groups split by dividers and a check after the current one; given
 * `onDescending`, each choice is offered in both directions, such as Name A–Z and Name Z–A. Given
 * `fallback`, its group comes first and the button shows while another sort is chosen; a sort has
 * no Use Default. `named` shows the current choice in place of the icon, as Browse's sources do.
 */
export function SortMenu<T extends string>(props: {
  groups: SortChoice<T>[][];
  value: T;
  onChange: (value: T) => void;
  descending?: boolean;
  onDescending?: (descending: boolean) => void;
  /** The usual sort, which leaves the button plain. */
  fallback?: T;
  disabled?: boolean;
  named?: boolean;
}) {
  const changed = () =>
    props.fallback !== undefined && (props.value !== props.fallback || !!props.descending);
  const chosen = () => props.groups.flat().find((c) => c.value === props.value);
  const usual = (group: SortChoice<T>[]) => group.some((c) => c.value === props.fallback);
  const items = (): MenuItem[] =>
    [...props.groups.filter(usual), ...props.groups.filter((g) => !usual(g))].flatMap((group, g) =>
      group.flatMap((c, i) => {
        const first = { divider: g > 0 && i === 0 };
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
    );
  return (
    <Menu
      label="Sort"
      items={items()}
      trigger={(p) => (
        <Button
          {...p}
          variant={changed() ? "secondary" : "ghost"}
          label={props.named ? undefined : "Sort"}
          aria-label="Sort"
          title="Sort"
          disabled={props.disabled}
          class={props.named ? "min-w-11 shrink px-2!" : undefined}
        >
          <Show when={props.named} fallback={<Icon of={ArrowDownUp} />}>
            <span class="min-w-0 truncate">{chosen()?.label}</span>
          </Show>
        </Button>
      )}
    />
  );
}
