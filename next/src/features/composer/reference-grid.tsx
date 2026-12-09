import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { useMediaList } from "../../queries/media";
import { Empty } from "../../ui/empty";

/** The pictures to pick from, with an upload tile first; picked ones show their slot number. */
export function Grid(props: {
  filter: { kind?: string; origin?: string; q?: string };
  picked: number[];
  onPick: (id: number) => void;
  upload: JSX.Element;
}) {
  const list = useMediaList(() => props.filter);
  const items = createMemo(() =>
    (list.data?.pages ?? []).flatMap((p) => p.items ?? []).slice(0, 60),
  );
  return (
    <div class="grid max-h-72 grid-cols-4 gap-1.5 overflow-y-auto sm:grid-cols-5">
      {props.upload}
      <For each={items()} fallback={<Empty class="col-span-3 py-6">Nothing matches.</Empty>}>
        {(m) => {
          const at = () => props.picked.indexOf(m.id);
          return (
            <button
              type="button"
              aria-label={m.title || `Picture ${m.id}`}
              aria-pressed={at() >= 0 ? "true" : "false"}
              onClick={() => props.onPick(m.id)}
              class="relative aspect-square overflow-hidden rounded-md outline-offset-2 aria-pressed:outline-2 aria-pressed:outline-foreground"
            >
              <img src={thumbUrl(m)} alt="" loading="lazy" class="size-full object-cover" />
              <Show when={at() >= 0}>
                <span class="tick absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-foreground text-xs text-background tabular-nums">
                  {at() + 1}
                </span>
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
}
