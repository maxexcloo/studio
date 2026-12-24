import { ArrowDownUp } from "lucide";
import { Show } from "solid-js";

import { Button } from "./button";
import { Icon } from "./icon";
import { Menu, type MenuItem } from "./menu";

/**
 * A sort; `order` labels its two directions, the usual first, where the menu offers both (`Name A–Z`
 * and `Name Z–A` unless given).
 */
export type SortChoice<T extends string> = {
  value: T;
  label: string;
  order?: [string, string];
};

/** The stretch of time a ranked sort looks over; the button names it by its `short` name. */
export type SortTime = {
  options: { value: string; label: string; short: string }[];
  value: string;
  onChange: (value: string) => void;
};

/**
 * Sort: choices in groups split by dividers and a check after the current one; given
 * `onDescending`, each choice is offered in both directions, such as Name A–Z and Name Z–A. Given
 * `fallback`, its group comes first; the button stays plain whatever is chosen, and a sort has no
 * Use Default. Given `time`, a Time section follows in the same menu, never a submenu. `named` shows
 * the current choice and a caret in place of the icon, as Browse's sources do, with its time
 * (`Top · Week`).
 */
export function SortMenu<T extends string>(props: {
  groups: SortChoice<T>[][];
  value: T;
  onChange: (value: T) => void;
  descending?: boolean;
  onDescending?: (descending: boolean) => void;
  /** The usual sort, whose group leads the menu. */
  fallback?: T;
  time?: SortTime;
  disabled?: boolean;
  named?: boolean;
}) {
  const chosen = () => {
    const label = props.groups.flat().find((c) => c.value === props.value)?.label;
    const time = props.time?.options.find((o) => o.value === props.time!.value);
    return label && (time ? `${label} · ${time.short}` : label);
  };
  const usual = (group: SortChoice<T>[]) => group.some((c) => c.value === props.fallback);
  const sorts = (): MenuItem[] =>
    [...props.groups.filter(usual), ...props.groups.filter((g) => !usual(g))].flatMap((group, g) =>
      group.flatMap((c, i): MenuItem[] => {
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
  const items = (): MenuItem[] => [
    ...sorts(),
    ...(props.time?.options ?? []).map((o, i) => ({
      ...(i === 0 && { section: "Time" }),
      label: o.label,
      checked: o.value === props.time!.value,
      onSelect: () => props.time!.onChange(o.value),
    })),
  ];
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
