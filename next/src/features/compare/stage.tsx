import { createSignal, For, Show } from "solid-js";
import type { StoreMedia } from "studio-web/types";

import type { Layout } from "./compare";
import { Side, SideBar, SplitView } from "./side";
import type { Side as SideOf } from "./sides";

/**
 * The sides in the chosen layout over one action bar for the selected side: the one last tapped,
 * else the winner, else the first. Only a tapped side plays its sound.
 */
export function Stage(props: {
  sides: SideOf[];
  itemOf: (s: SideOf) => StoreMedia | undefined;
  layout: Layout;
  winnerId?: number;
  onPick: (s: SideOf) => void;
  onSelect?: (s: SideOf) => void;
  onRetry?: (s: SideOf) => void;
}) {
  const [tapped, setTapped] = createSignal<string>();
  const selected = () =>
    props.sides.find((s) => s.key === tapped()) ??
    props.sides.find((s) => s.mediaId && s.mediaId === props.winnerId) ??
    props.sides[0];
  const isWinner = (s?: SideOf) => !!s?.mediaId && props.winnerId === s.mediaId;
  return (
    <>
      <div class="min-h-0 flex-1 overflow-y-auto px-2 md:px-4">
        <Show
          when={props.layout === "split"}
          fallback={
            <div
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
                    item={props.itemOf(s)}
                    winner={isWinner(s)}
                    selected={props.sides.length > 1 && selected() === s}
                    tall={props.layout === "scroll"}
                    heard={tapped() === s.key}
                    onSelect={() => {
                      setTapped(s.key);
                      props.onSelect?.(s);
                    }}
                    onRetry={props.onRetry && (() => props.onRetry!(s))}
                  />
                )}
              </For>
            </div>
          }
        >
          <SplitView items={props.sides.map((s) => ({ label: s.label, m: props.itemOf(s) }))} />
        </Show>
      </div>
      <div class="flex shrink-0 justify-center px-2 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <SideBar
          item={selected() && props.itemOf(selected()!)}
          winner={isWinner(selected())}
          onPick={() => props.onPick(selected()!)}
        />
      </div>
    </>
  );
}
