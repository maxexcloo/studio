import { createSignal, For, Show } from "solid-js";
import type { StoreMedia } from "studio-web/types";

import type { Layout } from "./compare";
import { Side, SplitView } from "./side";
import type { Side as SideOf } from "./sides";

/** The sides in the chosen layout; only the side last chosen plays its sound. */
export function Stage(props: {
  sides: SideOf[];
  itemOf: (s: SideOf) => StoreMedia | undefined;
  layout: Layout;
  winnerId?: number;
  onPick: (s: SideOf) => void;
  onRetry?: (s: SideOf) => void;
}) {
  const [heard, setHeard] = createSignal<string>();
  return (
    <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-4">
      <Show
        when={props.layout === "split"}
        fallback={
          <div
            class={
              props.layout === "scroll"
                ? "mx-auto flex max-w-3xl flex-col gap-4"
                : [
                    "grid h-full gap-2",
                    props.sides.length > 2
                      ? "grid-cols-2 md:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]"
                      : "grid-cols-1 md:grid-cols-2",
                  ]
            }
          >
            <For each={props.sides}>
              {(s, i) => (
                <Side
                  side={s}
                  index={i()}
                  item={props.itemOf(s)}
                  winner={!!s.mediaId && props.winnerId === s.mediaId}
                  tall={props.layout === "scroll"}
                  heard={heard() === s.key}
                  onHear={() => setHeard(heard() === s.key ? undefined : s.key)}
                  onRetry={props.onRetry && (() => props.onRetry!(s))}
                  onPick={() => props.onPick(s)}
                />
              )}
            </For>
          </div>
        }
      >
        <SplitView items={props.sides.map((s) => ({ label: s.label, m: props.itemOf(s) }))} />
      </Show>
    </div>
  );
}
