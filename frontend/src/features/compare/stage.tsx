import { createSignal, For, onSettled, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { sound } from "../../lib/sound";
import type { Layout } from "./compare";
import { Side, SideBar, SplitView } from "./side";
import type { Side as SideOf } from "./sides";

/**
 * The sides in the chosen layout over one action bar for the selected side: the one last tapped,
 * else the winner's, else the first, which it opens with in view. Only a tapped side plays its
 * sound.
 */
export function Stage(props: {
  sides: SideOf[];
  layout: Layout;
  winnerId?: number;
  /** Absent where no winner can be picked. */
  onPick?: (m: StoreMedia) => void;
  onRetry?: (s: SideOf) => Promise<unknown>;
}) {
  const [tapped, setTapped] = createSignal<string>();
  const selected = () =>
    props.sides.find((s) => s.key === tapped()) ??
    props.sides.find((s) => s.media && s.media.id === props.winnerId) ??
    props.sides[0];
  const ids = () => props.sides.flatMap((s) => (s.media ? [s.media.id] : []));
  let grid: HTMLDivElement | undefined;
  onSettled(() =>
    grid?.children[props.sides.indexOf(selected())]?.scrollIntoView({ block: "nearest" }),
  );
  return (
    <>
      <div class="min-h-0 flex-1 overflow-y-auto px-2 md:px-4">
        <Show
          when={props.layout === "split"}
          fallback={
            <div
              ref={grid}
              class={
                props.layout === "scroll"
                  ? "mx-auto flex max-w-3xl flex-col gap-4 p-1"
                  : [
                      "grid h-full gap-2 p-1",
                      props.sides.length > 2
                        ? "grid-cols-2 md:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]"
                        : "grid-cols-1 md:grid-cols-2",
                    ]
              }
            >
              <For each={props.sides}>
                {(s) => (
                  <Side
                    side={s}
                    item={s.media}
                    ids={ids()}
                    selected={props.sides.length > 1 && selected() === s}
                    winner={!!s.media && s.media.id === props.winnerId}
                    tall={props.layout === "scroll"}
                    heard={!sound.muted && selected() === s}
                    onSelect={() => setTapped(s.key)}
                    onRetry={props.onRetry && (() => props.onRetry!(s))}
                  />
                )}
              </For>
            </div>
          }
        >
          <SplitView
            items={props.sides.map((s) => ({ label: s.label, m: s.media }))}
            selected={props.sides.indexOf(selected())}
          />
        </Show>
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
