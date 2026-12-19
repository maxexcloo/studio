import { For, Show } from "solid-js";

import { scaled } from "../../theme/presets";
import { LINE, LINE_MIN_WIDTH, type Box, type Cell } from "./layout";

type MediaCell = Extract<Cell, { type: "media" }>;

/** The Differences line under each tile of a row that has one, wrapped in full. */
export function Lines(props: {
  tiles: { cell: Cell; box: Box }[];
  lines: ReadonlyMap<number, string>;
}) {
  return (
    <For each={props.tiles}>
      {(t) => (
        <Show
          when={
            t.box.width >= LINE_MIN_WIDTH &&
            t.cell.type === "media" &&
            props.lines.get((t.cell as MediaCell).item.id)
          }
        >
          {(line) => (
            <span
              class="pointer-events-none absolute px-0.5 text-xs wrap-anywhere text-muted"
              style={{
                left: `${t.box.left}px`,
                width: `${t.box.width}px`,
                top: `${t.box.top + t.box.height}px`,
                "line-height": `${scaled(LINE)}px`,
              }}
            >
              {line()}
            </span>
          )}
        </Show>
      )}
    </For>
  );
}
