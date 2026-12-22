import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";

import { desktop } from "../lib/viewport";
import { Chip } from "./chips";

/** A labelled figure; one without a value wasn't measured or is zero, and isn't shown. */
export type Stat = readonly [label: string, value: string | undefined];
export type StatRow = {
  key: string;
  name: string;
  flag?: string;
  stats: readonly Stat[];
  /** A control at the row's end, such as Delete. */
  trailing?: JSX.Element;
};

/** Labelled figures on a line that wraps, each label muted before its value. */
export const Stats = (props: { stats: readonly Stat[]; class?: string }) => {
  const valued = () => props.stats.filter(([, value]) => value);
  return (
    <Show when={valued().length}>
      <dl class={["flex flex-wrap gap-x-4 gap-y-0.5 text-xs", props.class]}>
        <For each={valued()}>
          {([label, value]) => (
            <div class="flex gap-1.5 whitespace-nowrap">
              <dt class="text-muted">{label}</dt>
              <dd class="tabular-nums">{value}</dd>
            </div>
          )}
        </For>
      </dl>
    </Show>
  );
};

/**
 * Records and their figures as labelled values: an aligned table on desktop where its columns fit
 * (six at most), else each record's name over its figures. Columns no record has a value for are
 * left out.
 */
export function StatTable(props: { rows: StatRow[] }) {
  // In the order the records list them, whichever record first has a value.
  const columns = createMemo(() => {
    const valued = new Set(
      props.rows.flatMap((r) => r.stats.filter(([, value]) => value).map(([label]) => label)),
    );
    return [...new Set(props.rows.flatMap((r) => r.stats.map(([label]) => label)))].filter(
      (label) => valued.has(label),
    );
  });
  const name = (r: StatRow) => (
    <span class="flex min-w-0 items-center gap-2">
      <span class="truncate text-base md:text-sm">{r.name}</span>
      <Show when={r.flag}>{(flag) => <Chip size="sm">{flag()}</Chip>}</Show>
    </span>
  );
  return (
    <Show
      when={desktop() && columns().length <= 6}
      fallback={
        <For each={props.rows} keyed={(r) => r.key}>
          {(r) => (
            <div class="flex items-start gap-2 py-3">
              <div class="min-w-0 flex-1 space-y-1">
                {name(r())}
                <Stats stats={r().stats} />
              </div>
              {r().trailing}
            </div>
          )}
        </For>
      }
    >
      <table class="w-full text-sm">
        <thead>
          <tr class="text-xs text-muted">
            <th class="py-2 text-left font-normal">Name</th>
            <For each={columns()}>
              {(label) => (
                <th class="py-2 pl-4 text-right font-normal whitespace-nowrap">{label}</th>
              )}
            </For>
          </tr>
        </thead>
        <tbody class="divide-y divide-separator border-t border-separator">
          <For each={props.rows} keyed={(r) => r.key}>
            {(r) => (
              <tr>
                <td class="w-full max-w-0 py-2.5">{name(r())}</td>
                <For each={columns()}>
                  {(label) => (
                    <td class="py-2.5 pl-4 text-right whitespace-nowrap tabular-nums">
                      {r().stats.find(([l]) => l === label)?.[1]}
                    </td>
                  )}
                </For>
                <Show when={props.rows.some((row) => row.trailing)}>
                  <td class="pl-2">{r().trailing}</td>
                </Show>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </Show>
  );
}
