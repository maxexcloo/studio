import type { JSX } from "@solidjs/web";
import { createMemo, For, Show, type Accessor } from "solid-js";

import { useRevealed } from "../../lib/reveal";
import { collate } from "../../lib/sort";
import { Group } from "../../ui/group";
import { familyOrder } from "../../ui/menu-items";

export const NO_FAMILY = "Other";
const FIRST = ["Image", "Video", "Audio", "Text"];
const rank = (type: string) =>
  type === "Other" ? 5 : FIRST.includes(type) ? FIRST.indexOf(type) : 4;
/** Images, Videos, Audio and Text, then the other types A–Z, Other last. */
export const typeOrder = (a: string, b: string) => rank(a) - rank(b) || collate(a, b);
/** A type as it names a list of its models or LoRAs. */
export const typeTitle = (type: string) =>
  type === "Image" || type === "Video" ? `${type}s` : type;

type Family<T> = { family: string; id: string; rows: T[]; type: string };

/**
 * Models or LoRAs in one collapsible box per type and family, their order kept within it. `after`
 * shows beneath once every row has, so the rows don't push it down as they mount.
 */
export function TypeGroups<T extends { id: string }>(props: {
  rows: T[];
  typeOf: (row: T) => string;
  familyOf: (row: T) => string | undefined;
  children: (row: Accessor<T>) => JSX.Element;
  after?: JSX.Element;
}) {
  const families = createMemo(() => {
    const all = new Map<string, Family<T>>();
    for (const row of props.rows) {
      const type = props.typeOf(row);
      const family = props.familyOf(row) || NO_FAMILY;
      const id = `${type}/${family}`;
      if (!all.has(id)) all.set(id, { family, id, rows: [], type });
      all.get(id)!.rows.push(row);
    }
    return [...all.values()].sort(
      (a, b) => typeOrder(a.type, b.type) || familyOrder(a.family, b.family),
    );
  });
  const countOf = (type: string) => families().filter((f) => f.type === type).length;
  const heading = (f: Family<T>) =>
    f.family !== NO_FAMILY || countOf(f.type) > 1
      ? `${typeTitle(f.type)} · ${f.family}`
      : typeTitle(f.type);
  const revealed = useRevealed(families, (f) => f.rows, 12);
  const done = createMemo((was?: boolean) => was || revealed.done());
  return (
    <>
      <div class="space-y-5 pt-5 empty:hidden">
        <For each={revealed.groups()} keyed={(f) => f.id}>
          {(f) => (
            <Group collapsible title={heading(f())} note={f().rows.length}>
              <For each={revealed.rows(f())} keyed={(row) => row.id}>
                {props.children}
              </For>
            </Group>
          )}
        </For>
      </div>
      <Show when={done()}>{props.after}</Show>
    </>
  );
}
