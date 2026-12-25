import { ArrowDownUp } from "lucide";

import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { sortGroups } from "../../ui/sort-menu";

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
 * its icon): groups split by dividers, the first given leading as the usual, the rest A–Z. Given `time`, a ranked sort is offered once for each time, named by both (`Top – This
 * Week`); a phone, short of room, opens a ranked sort's times from its row. One pick sets both.
 */
export function BrowseSort<T extends string>(props: {
  groups: Choice<T>[][];
  value: T;
  onChange: (sort: T) => void;
  time?: Times<T>;
}) {
  const ranked = (c: Choice<T>) => !!props.time?.ranks(c.value);
  const times = (c: Choice<T>, short: boolean): MenuItem[] =>
    props.time!.options.map((o) => ({
      label: short ? o.label : `${c.label} – ${o.label}`,
      checked: c.value === props.value && o.value === props.time!.value,
      onSelect: () => props.time!.onChange(c.value, o.value),
    }));
  const items = (): MenuItem[] =>
    sortGroups(props.groups, props.groups[0]?.[0]?.value).flatMap((group, g) =>
      group.flatMap((c, i): MenuItem[] => {
        const first = { divider: g > 0 && i === 0 };
        const checked = c.value === props.value;
        if (!ranked(c))
          return [{ ...first, label: c.label, checked, onSelect: () => props.onChange(c.value) }];
        if (!desktop()) return [{ ...first, label: c.label, checked, items: times(c, true) }];
        const [head, ...rest] = times(c, false);
        return [{ ...head!, ...first }, ...rest];
      }),
    );
  const name = () => {
    const c = props.groups.flat().find((x) => x.value === props.value);
    const time = c && ranked(c) && props.time!.options.find((o) => o.value === props.time!.value);
    return time ? `${c.label} – ${time.label}` : (c?.label ?? "");
  };
  return (
    <Menu
      label="Sort"
      items={items}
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
