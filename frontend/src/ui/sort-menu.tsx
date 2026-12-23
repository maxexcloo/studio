import { ArrowDownUp } from "lucide";
import { Show } from "solid-js";

import { desktop } from "../lib/viewport";
import { Button } from "./button";
import { Icon } from "./icon";
import { Menu, type MenuItem } from "./menu";

/**
 * A sort; `order` names its two directions, ascending first, where the menu offers both, and
 * `ranges` its time ranges, which open beside it so the menu stays short; the button names a range
 * by its `short` name.
 */
export type SortChoice<T extends string> = {
  value: T;
  label: string;
  /** Its name on a phone's button, where the whole label has no room. */
  short?: string;
  order?: [string, string];
  ranges?: { value: T; label: string; short: string }[];
};

/**
 * Sort: choices in groups split by dividers and a check after the current one; given
 * `onDescending`, each choice is offered in both directions, such as Name A–Z and Name Z–A. Given
 * `fallback`, its group comes first; the button stays plain whatever is chosen, and a sort has no
 * Use Default. `named` shows the current choice and a caret in place of the icon, as Browse's sources
 * do, a ranged sort with its range (`Top · Week`).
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
  named?: boolean;
}) {
  const within = (c: SortChoice<T>) => c.ranges?.find((r) => r.value === props.value);
  const chosen = () => {
    const c = props.groups.flat().find((c) => c.value === props.value || within(c));
    const name = c && ((!desktop() && c.short) || c.label);
    return c && within(c) ? `${name} · ${within(c)!.short}` : name;
  };
  const usual = (group: SortChoice<T>[]) =>
    group.some(
      (c) => c.value === props.fallback || c.ranges?.some((r) => r.value === props.fallback),
    );
  const items = (): MenuItem[] =>
    [...props.groups.filter(usual), ...props.groups.filter((g) => !usual(g))].flatMap((group, g) =>
      group.flatMap((c, i): MenuItem[] => {
        const first = { divider: g > 0 && i === 0 };
        if (c.ranges)
          return [
            {
              ...first,
              label: c.label,
              checked: !!within(c),
              items: c.ranges.map((r) => ({
                label: r.label,
                checked: r.value === props.value,
                onSelect: () => props.onChange(r.value),
              })),
            },
          ];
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
          variant="ghost"
          label={props.named ? undefined : "Sort"}
          aria-label="Sort"
          title="Sort"
          disabled={props.disabled}
          menu={props.named}
          class={props.named ? "min-w-11 shrink px-2!" : undefined}
        >
          <Show when={props.named} fallback={<Icon of={ArrowDownUp} />}>
            <span class="min-w-0 truncate">{chosen()}</span>
          </Show>
        </Button>
      )}
    />
  );
}
