import { ArrowDownUp } from "lucide";

import { desktop } from "../../lib/screen/viewport";
import { Button } from "../../ui/buttons/button";
import { Icon } from "../../ui/marks/icon";
import { Menu, type MenuItem } from "../../ui/menus/menu";
import { byLabel } from "../../ui/menus/menu-items";
import { sortGroups } from "../../ui/menus/sort-menu";

/** A sort of Reddit's or Civitai's. */
type Choice<T extends string> = { value: T; label: string };

/** The times the sorts `ranks` names look over, `value` the one chosen. */
type Times<T extends string> = {
  options: Choice<string>[];
  value: string;
  ranks: (sort: T) => boolean;
  /** Sets the sort and its time together. */
  onChange: (sort: T, time: string) => void;
};

/**
 * A browser's Sort, its button naming the sort chosen on desktop (a phone's row has room only for
 * its icon). Given times, each ranked sort heads its own, so one press picks both, and the sorts
 * that take none come after them.
 */
export function BrowseSort<T extends string>(props: {
  groups: Choice<T>[][];
  value: T;
  onChange: (sort: T) => void;
  time?: Times<T>;
}) {
  const ranked = (c: Choice<T>) => !!props.time?.ranks(c.value);
  const items = (): MenuItem[] => {
    const groups = sortGroups(props.groups, props.groups[0]?.[0]?.value);
    const time = props.time;
    if (!time)
      return groups.flatMap((group, g) =>
        group.map((c, i) => ({
          divider: g > 0 && i === 0,
          label: c.label,
          checked: c.value === props.value,
          onSelect: () => props.onChange(c.value),
        })),
      );
    const all = groups.flat();
    // The usual sort leads, where it takes no time, and the rest go A–Z.
    const untimed = all.filter((c) => !ranked(c));
    const usual = untimed.filter((c) => c.value === props.groups[0]?.[0]?.value);
    return [
      ...all.filter(ranked).flatMap((c) =>
        time.options.map((o, i) => ({
          section: i ? undefined : c.label,
          label: o.label,
          checked: c.value === props.value && o.value === time.value,
          onSelect: () => time.onChange(c.value, o.value),
        })),
      ),
      ...[...usual, ...byLabel(untimed.filter((c) => !usual.includes(c)))].map((c, i) => ({
        section: i ? undefined : "Other",
        label: c.label,
        checked: c.value === props.value,
        onSelect: () => props.onChange(c.value),
      })),
    ];
  };
  const name = () => {
    const c = props.groups.flat().find((x) => x.value === props.value);
    const time = c && ranked(c) && props.time!.options.find((o) => o.value === props.time!.value);
    return time ? `${c.label} – ${time.label}` : (c?.label ?? "");
  };
  return (
    <Menu
      label="Sort"
      items={items}
      columns={!!props.time}
      trigger={(p) =>
        desktop() ? (
          <Button {...p} variant="ghost" menu aria-label={`Sort: ${name()}`} class="gap-1.5 px-2!">
            {name()}
          </Button>
        ) : (
          <Button {...p} variant="ghost" label={`Sort: ${name()}`}>
            <Icon of={ArrowDownUp} />
          </Button>
        )
      }
    />
  );
}
