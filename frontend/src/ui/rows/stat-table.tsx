import type { JSX } from "@solidjs/web";
import { ArrowDown, ArrowUp } from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { collate } from "../../lib/lists/sort";
import { desktop } from "../../lib/screen/viewport";
import { Icon } from "../marks/icon";

/**
 * A labelled figure; one without a value wasn't measured or is zero, and isn't shown. A table sorts
 * by a column whose figures give the number they stand for.
 */
export type Stat = readonly [
  label: string,
  value: string | undefined,
  order?: number,
  /** Shown under the column's heading rather than in each cell. */
  unit?: string,
];
export type StatRow = {
  key: string;
  name: string;
  flag?: string;
  stats: readonly Stat[];
  /** A control at the row's end, such as Delete. */
  trailing?: JSX.Element;
};

const withUnit = (unit?: string) => (unit === "%" ? unit : unit ? ` ${unit}` : "");
const LAYOUTS = {
  card: {
    list: "text-xs grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-4 gap-y-2",
    fact: "",
  },
  row: {
    list: "text-xs grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-x-3 gap-y-1.5",
    fact: "",
  },
  inline: {
    list: "text-xs flex flex-wrap gap-x-4 gap-y-0.5",
    fact: "flex gap-1.5 whitespace-nowrap",
  },
  words: { list: "space-y-2.5 text-sm", fact: "" },
};

/**
 * Facts to find at a glance: each value under its muted label, in columns that line up and wrap
 * whole. `row` fits a record's row, `inline` sets them along a line of controls, and
 * `words` gives each written value the full width.
 */
export const Stats = (props: { stats: readonly Stat[]; layout?: keyof typeof LAYOUTS }) => {
  const layout = () => LAYOUTS[props.layout ?? "card"];
  const valued = () => props.stats.filter(([, value]) => value);
  return (
    <Show when={valued().length}>
      <dl class={layout().list}>
        <For each={valued()} keyed={([label]) => label}>
          {(stat) => (
            <div class={["min-w-0", layout().fact]}>
              <dt class="text-xs text-muted">{stat()[0]}</dt>
              <dd class="wrap-break-word text-foreground tabular-nums">
                {stat()[1]}
                {withUnit(stat()[3])}
              </dd>
            </div>
          )}
        </For>
      </dl>
    </Show>
  );
};

/**
 * Records and their figures as a table: a header row naming each column over its unit, figures
 * right-aligned beneath. Columns no record has a value for are left out. A table too wide for its
 * card scrolls sideways within it, the names staying put. Where figures give their numbers, a
 * heading sorts by its column, largest first, and Name sorts A–Z; pressed again, it turns the order over.
 */
export function StatTable(props: {
  rows: StatRow[];
  /** The column the rows arrive sorted by, `Name` (or `nameLabel`) for A–Z. */
  sorted?: string;
  /** Whether that is smallest first, or A–Z; else Name is A–Z and figures largest first. */
  ascending?: boolean;
  /** Changes when the caller re-sorts `rows`, clearing any local column sort. */
  sortKey?: string;
  /** Heading for the first column (defaults to `Name`). */
  nameLabel?: string;
}) {
  const firstColumn = () => props.nameLabel ?? "Name";
  // In the order the records list them, whichever record first has a value.
  const columns = createMemo(() => {
    const valued = new Set(
      props.rows.flatMap((r) => r.stats.filter(([, value]) => value).map(([label]) => label)),
    );
    return [...new Set(props.rows.flatMap((r) => r.stats.map(([label]) => label)))].filter(
      (label) => valued.has(label),
    );
  });
  const order = (r: StatRow, label: string) => r.stats.find(([l]) => l === label)?.[2];
  const unit = (label: string) =>
    props.rows.flatMap((r) => r.stats).find(([l, , , u]) => l === label && u)?.[3];
  const sortable = (label: string) => props.rows.some((r) => order(r, label) !== undefined);
  const [chosen, setChosen] = createSignal<{ label: string; ascending: boolean }>();
  createEffect(
    () => [props.sorted, props.sortKey] as const,
    () => setChosen(undefined),
  );
  const sort = () => {
    const own = chosen();
    if (own || !props.sorted) return own;
    const label = props.sorted === "Name" ? firstColumn() : props.sorted;
    return { label, ascending: props.ascending ?? label === firstColumn() };
  };
  const press = (label: string) => {
    const now = sort();
    setChosen({
      label,
      ascending: now?.label === label ? !now.ascending : label === firstColumn(),
    });
  };
  const ariaSort = (label: string) => {
    const now = sort();
    return now?.label === label ? (now.ascending ? "ascending" : "descending") : undefined;
  };
  const rows = createMemo(() => {
    const by = chosen();
    if (!by) return props.rows;
    const sign = by.ascending ? 1 : -1;
    if (by.label === firstColumn())
      return [...props.rows].sort((a, b) => sign * collate(a.name, b.name));
    // A row without the figure stays last either way.
    return [...props.rows].sort((a, b) => {
      const [x, y] = [order(a, by.label), order(b, by.label)];
      return x === undefined || y === undefined
        ? +(x === undefined) - +(y === undefined)
        : sign * (x - y);
    });
  });
  /** A column's heading, a button where the column sorts; the arrow sits in the gap between columns. */
  const heading = (label: string, numeric: boolean) => (
    <Show when={numeric ? sortable(label) : columns().some(sortable)} fallback={label}>
      <button
        type="button"
        class={[
          "relative cursor-pointer touch-target rounded-sm outline-none focus-visible:status-focused",
          ariaSort(label) && "text-foreground",
        ]}
        onClick={() => press(label)}
      >
        {label}
        <Show when={ariaSort(label)}>
          <Icon
            of={ariaSort(label) === "ascending" ? ArrowUp : ArrowDown}
            class={["absolute top-0.5 size-3", numeric ? "right-full mr-0.5" : "left-full ml-0.5"]}
          />
        </Show>
      </button>
    </Show>
  );
  const sticky = "sticky left-0 z-1 bg-(--card-surface) text-left";
  return (
    // Bled to its card's edges, so a table too wide scrolls to the end of the card, not short of it.
    <div class="-mx-4 overflow-x-auto overscroll-x-contain rounded-lg">
      <table class="w-full text-sm">
        <thead>
          <tr class="align-top text-xs text-muted">
            <th class={[sticky, "py-2 pl-4 font-normal"]} aria-sort={ariaSort(firstColumn())}>
              {heading(firstColumn(), false)}
            </th>
            <For each={columns()} keyed={(label) => label}>
              {(label) => (
                <th
                  class="py-2 pl-4 text-right font-normal whitespace-nowrap last:pr-4"
                  aria-sort={ariaSort(label())}
                >
                  {heading(label(), true)}
                  <Show when={unit(label())}>{(u) => <div class="opacity-70">{u()}</div>}</Show>
                </th>
              )}
            </For>
            <Show when={props.rows.some((row) => row.trailing)}>
              <td class="pr-4" />
            </Show>
          </tr>
        </thead>
        <tbody class="divide-y divide-separator border-t border-separator">
          <For each={rows()} keyed={(r) => r.key}>
            {(r) => (
              <tr>
                {/* The name takes the room the figures leave and cuts off, no narrower than reads. */}
                <td
                  class={[
                    sticky,
                    "w-full max-w-0 py-2.5 pr-3 pl-4",
                    desktop() ? "min-w-44" : "min-w-36",
                  ]}
                >
                  <div class="truncate">{r().name}</div>
                  <div class="truncate text-xs text-muted empty:hidden">{r().flag}</div>
                </td>
                <For each={columns()} keyed={(label) => label}>
                  {(label) => (
                    <td class="py-2.5 pl-4 text-right whitespace-nowrap tabular-nums last:pr-4">
                      {r().stats.find(([l]) => l === label())?.[1]}
                    </td>
                  )}
                </For>
                <Show when={props.rows.some((row) => row.trailing)}>
                  <td class="pr-4 pl-2">{r().trailing}</td>
                </Show>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}
