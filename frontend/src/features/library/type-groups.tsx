import type { JSX } from "@solidjs/web";
import { createMemo, For, Show, type Accessor } from "solid-js";

import { useRevealed } from "../../lib/reveal";
import { collate } from "../../lib/sort";
import { Group, GroupHeader } from "../../ui/group";
import { familyOrder } from "../../ui/menu-items";

export const NO_FAMILY = "No Family";
const FIRST = ["Image", "Video", "Audio", "Text"];
const rank = (type: string) =>
  type === "Other" ? 5 : FIRST.includes(type) ? FIRST.indexOf(type) : 4;
/** Images, Videos, Audio and Text, then the other types A–Z, Other last. */
export const typeOrder = (a: string, b: string) => rank(a) - rank(b) || collate(a, b);
/** A type as it names a list of its models or LoRAs. */
export const typeTitle = (type: string) =>
  type === "Image" || type === "Video" ? `${type}s` : type;

type Family<T> = { family: string; id: string; rows: T[]; type: string };

/** Models or LoRAs in a box per type, under a quiet row per family, their order kept within it. */
export function TypeGroups<T extends { id: string }>(props: {
  rows: T[];
  typeOf: (row: T) => string;
  familyOf: (row: T) => string | undefined;
  children: (row: Accessor<T>) => JSX.Element;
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
      (a, b) =>
        typeOrder(a.type, b.type) ||
        Number(a.family === NO_FAMILY) - Number(b.family === NO_FAMILY) ||
        familyOrder(a.family, b.family),
    );
  });
  const of = (type: string) => families().filter((f) => f.type === type);
  const revealed = useRevealed(families, (f) => f.rows, 12);
  const types = createMemo(() => [...new Set(revealed.groups().map((f) => f.type))]);
  return (
    <div class="space-y-5">
      <For each={types()}>
        {(type) => (
          <Group title={typeTitle(type)} note={of(type).reduce((n, f) => n + f.rows.length, 0)}>
            <For each={revealed.groups().filter((f) => f.type === type)} keyed={(f) => f.id}>
              {(f) => (
                <>
                  {/* A type whose models name no family needs no heading to say so. */}
                  <Show when={f().family !== NO_FAMILY || of(type).length > 1}>
                    <GroupHeader sub title={f().family} note={f().rows.length} />
                  </Show>
                  <For each={revealed.rows(f())} keyed={(row) => row.id}>
                    {props.children}
                  </For>
                </>
              )}
            </For>
          </Group>
        )}
      </For>
    </div>
  );
}
