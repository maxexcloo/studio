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
 * its icon): all sort options and, when given, time periods sit in one flat menu with no submenus.
 */
export function BrowseSort<T extends string>(props: {
  groups: Choice<T>[][];
  value: T;
  onChange: (sort: T) => void;
  time?: Times<T>;
}) {
  const ranked = (c: Choice<T>) => !!props.time?.ranks(c.value);
  const currentRanked = () => !!props.time?.ranks(props.value);
  const defaultRanked = () => props.groups.flat().find(ranked)?.value ?? props.value;
  const items = (): MenuItem[] => {
    const sorts = sortGroups(props.groups, props.groups[0]?.[0]?.value).flatMap((group, g) =>
      group.map((c, i): MenuItem => ({
        divider: g > 0 && i === 0,
        label: c.label,
        checked: c.value === props.value,
        onSelect: () =>
          ranked(c) ? props.time!.onChange(c.value, props.time!.value) : props.onChange(c.value),
      })),
    );
    if (!props.time?.options.length) return sorts;
    const times = props.time.options.map((o, i): MenuItem => ({
      section: i === 0 ? "Time" : undefined,
      divider: i === 0,
      label: o.label,
      checked: currentRanked() && o.value === props.time!.value,
      onSelect: () =>
        props.time!.onChange(currentRanked() ? props.value : defaultRanked(), o.value),
    }));
    return [...sorts, ...times];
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
