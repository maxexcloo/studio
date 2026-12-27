import type { JSX } from "@solidjs/web";
import { ArrowDown, ArrowUp } from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { collate } from "../lib/sort";
import { desktop } from "../lib/viewport";
import { Icon } from "./icon";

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
  card: { list: "grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-4 gap-y-2", fact: "" },
  row: { list: "grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-x-3 gap-y-1.5", fact: "" },
  inline: { list: "flex flex-wrap gap-x-4 gap-y-0.5", fact: "flex gap-1.5 whitespace-nowrap" },
};

/**
 * Facts to find at a glance: each value under its muted label, in columns that line up and wrap
 * whole. `row` fits a record's row, and `inline` sets them along a line of controls.
 */
export const Stats = (props: { stats: readonly Stat[]; layout?: keyof typeof LAYOUTS }) => {
  const layout = () => LAYOUTS[props.layout ?? "card"];
  const valued = () => props.stats.filter(([, value]) => value);
  return (
    <Show when={valued().length}>
      <dl class={["text-xs", layout().list]}>
        <For each={valued()} keyed={([label]) => label}>
          {(stat) => (
            <div class={["min-w-0", layout().fact]}>
              <dt class="text-muted">{stat()[0]}</dt>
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
 * heading sorts by its column, largest first, and Name sorts A–Z.
 */
export function StatTable(props: {
  rows: StatRow[];
  /** The column the rows arrive sorted by, `Name` (or `nameLabel`) for A–Z. */
  sorted?: string;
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
  const [chosen, setChosen] = createSignal<string>();
  createEffect(
    () => [props.sorted, props.sortKey] as const,
    () => setChosen(undefined),
  );
  const sort = () => {
    const s = chosen() ?? props.sorted;
    return s === "Name" ? firstColumn() : s;
  };
  const rows = createMemo(() => {
    const by = chosen();
    if (!by) return props.rows;
    if (by === firstColumn()) return [...props.rows].sort((a, b) => collate(a.name, b.name));
    return [...props.rows].sort(
      (a, b) => (order(b, by) ?? -Infinity) - (order(a, by) ?? -Infinity),
    );
  });
  /** A column's heading, a button where the column sorts; the arrow sits in the gap between columns. */
  const heading = (label: string, numeric: boolean) => (
    <Show when={numeric ? sortable(label) : columns().some(sortable)} fallback={label}>
      <button
        type="button"
        class={[
          "relative cursor-pointer touch-target rounded-sm outline-none focus-visible:status-focused",
          sort() === label && "text-foreground",
        ]}
        onClick={() => setChosen(label)}
      >
        {label}
        <Show when={sort() === label}>
          <Icon
            of={numeric ? ArrowDown : ArrowUp}
            class={["absolute top-0.5 size-3", numeric ? "right-full mr-0.5" : "left-full ml-0.5"]}
          />
        </Show>
      </button>
    </Show>
  );
  const sticky = "sticky left-0 z-1 bg-(--card-surface) text-left";
  return (
    // Bled to its card's edges, so a table too wide scrolls to the end of the card, not short of it.
    <div class="-mx-4 overflow-x-auto overscroll-x-contain rounded-b-lg">
      <table class="w-full text-sm">
        <thead>
          <tr class="align-top text-xs text-muted">
            <th
              class={[sticky, "py-2 pl-4 font-normal"]}
              aria-sort={sort() === firstColumn() ? "ascending" : undefined}
            >
              {heading(firstColumn(), false)}
            </th>
            <For each={columns()} keyed={(label) => label}>
              {(label) => (
                <th
                  class="py-2 pl-4 text-right font-normal whitespace-nowrap last:pr-4"
                  aria-sort={sort() === label() ? "descending" : undefined}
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
