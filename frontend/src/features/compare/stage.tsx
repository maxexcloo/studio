import { useLocation } from "@solidjs/router";
import { createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { lastShown, setLastShown } from "../../app/viewer/viewer-link";
import { sound } from "../../lib/playback/sound";
import { Empty } from "../../ui/marks/empty";
import type { Side as SideOf } from "../viewer/compare/compare-sides";
import { Split } from "../viewer/compare/compare-split";
import type { Layout } from "./compare";
import { fit, type Matrix } from "./grid";
import { MatrixGrid } from "./matrix-grid";
import { Side, SideBar } from "./side";

/** The grid's gap, its padding for the selected side's ring and a side's label row, in pixels (`gap-2`, `p-1`, `h-8`). */
const GAP = 8,
  PAD = 4,
  LABEL = 44;

/**
 * The sides in the chosen layout over one action bar for the selected side: the one last tapped or
 * seen in the viewer, else the winner's, else the first, which it opens with in view. The grid shows
 * every side at the sides' shape, as large as fits its box, and scrolls once they would be too
 * small; Split shows the selected side against another. Only the selected side plays its sound.
 */
export function Stage(props: {
  sides: SideOf[];
  layout: Layout;
  /** The sides as prompts against models, which the grid lays out so. */
  matrix?: Matrix;
  /** Makes the rest of the models kept after a scout round. */
  onContinue?: (models: string[]) => Promise<unknown>;
  winnerId?: number;
  /** Absent where no winner can be picked. */
  onPick?: (m: StoreMedia) => void;
  onRetry?: (s: SideOf) => Promise<unknown>;
}) {
  // The viewer takes the comparison's place while open, so coming back makes it anew.
  const location = useLocation();
  const back = untrack(() => (lastShown()?.from === location.pathname ? lastShown() : undefined));
  const [tapped, setTapped] = createSignal<string | undefined>(back && `m${back.id}`);
  onSettled(() => void (back && setLastShown(undefined)));
  const [against, setAgainst] = createSignal<string>();
  const chosen = () =>
    props.sides.find((s) => s.key === tapped()) ??
    props.sides.find((s) => s.media && s.media.id === props.winnerId) ??
    props.sides[0];
  const done = () => props.sides.filter((s): s is SideOf & { media: StoreMedia } => !!s.media);
  const split = () => props.layout === "split" && done().length > 1;
  // Split's left side is the selected one, so the action bar acts on it.
  const left = () => done().find((s) => s === chosen()) ?? done()[0];
  const right = () =>
    done().find((s) => s.key === against() && s !== left()) ?? done().find((s) => s !== left())!;
  const selected = () => (split() ? left() : chosen());
  const ids = () => done().map((s) => s.media.id);

  let box!: HTMLDivElement, grid: HTMLDivElement | undefined;
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  onSettled(() => {
    const resize = new ResizeObserver(() =>
      setSize({ width: box.clientWidth, height: box.clientHeight }),
    );
    resize.observe(box);
    return () => resize.disconnect();
  });
  // The sides' shape on average; a side without a result yet takes it too.
  const aspect = () =>
    done().reduce((sum, s) => sum + s.media.width / s.media.height, 0) / done().length || 1;
  const cells = createMemo(() =>
    fit(props.sides.length, size().width - PAD * 2, size().height - PAD * 2, aspect(), GAP, LABEL),
  );
  onSettled(
    () =>
      void grid?.children[props.sides.indexOf(selected())]?.scrollIntoView({ block: "nearest" }),
  );
  const Cell = (p: { side: SideOf }) => (
    <Side
      side={p.side}
      item={p.side.media}
      ids={ids()}
      selected={props.sides.length > 1 && selected()?.key === p.side.key}
      winner={!!p.side.media && p.side.media!.id === props.winnerId}
      aspect={aspect()}
      heard={!sound.muted && selected()?.key === p.side.key}
      onSelect={() => setTapped(p.side.key)}
      onRetry={props.onRetry && (() => props.onRetry!(p.side))}
    />
  );
  return (
    <>
      <div class="min-h-0 flex-1 px-2 md:px-4">
        <div
          ref={box}
          class={[
            "size-full overflow-y-auto",
            { "overflow-x-auto [container-type:size]": !!props.matrix },
          ]}
        >
          <Show
            when={props.layout === "split"}
            fallback={
              <Show
                when={props.matrix}
                fallback={
                  <div
                    ref={grid}
                    class="grid min-h-full content-center justify-center gap-2 p-1"
                    style={{
                      "grid-template-columns": `repeat(${cells().columns}, ${cells().width}px)`,
                    }}
                  >
                    <For each={props.sides} keyed={(s) => s.key}>
                      {(s) => <Cell side={s()} />}
                    </For>
                  </div>
                }
              >
                {(matrix) => (
                  <MatrixGrid matrix={matrix()} onContinue={props.onContinue} cell={Cell} />
                )}
              </Show>
            }
          >
            <Show when={split()} fallback={<Empty>Split Needs Two Finished Sides</Empty>}>
              <Split
                sides={done().map((s) => ({ value: s.key, label: s.label }))}
                left={left().key}
                right={right().key}
                onLeft={setTapped}
                onRight={setAgainst}
                leftItem={left().media}
                rightItem={right().media}
              />
            </Show>
          </Show>
        </div>
      </div>
      <div class="flex shrink-0 justify-center pt-2 dock-area">
        <SideBar
          item={selected()?.media}
          ids={ids()}
          winner={!!selected()?.media && selected()?.media?.id === props.winnerId}
          onPick={ids().length > 1 ? props.onPick : undefined}
        />
      </div>
    </>
  );
}
