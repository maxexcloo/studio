import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { placeholderOf, thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { useFirstFrame } from "../../lib/reveal";
import { useMediaList } from "../../queries/media";
import { Empty } from "../../ui/empty";
import { SCROLLS } from "./picker";

/** Items mounted with the picker, about a screenful; the rest follow its first frame. */
const OPENING = 24;

/** The items to pick from, named by what they are, with an upload tile first when given; picked ones show their slot number. */
export function Grid(props: {
  label: string;
  filter: { kind?: string; origin?: string; q?: string; sort?: string; verdict?: string };
  picked: number[];
  onPick: (m: StoreMedia) => void;
  /** Space previews a tile. */
  onPreview: (id: number) => void;
  upload?: JSX.Element;
}) {
  const list = useMediaList(() => props.filter);
  const framed = useFirstFrame();
  const items = createMemo(() => (framed() ? list.items() : list.items().slice(0, OPENING)));
  const slotOf = createMemo(() => new Map(props.picked.map((id, i) => [id, i])));
  // A signal, as a cached list can have a next page before the sentinel mounts.
  const [more, setMore] = createSignal<HTMLDivElement | null>(null, { ownedWrite: true });
  let grid!: HTMLDivElement;
  // The next page loads while the end of the list is still a few rows off. Each page watches afresh,
  // so one that leaves the end near asks for another.
  createEffect(
    () => [more(), list.hasNextPage, items().length] as const,
    ([el, has]) => {
      if (!el || !has) return;
      const watch = new IntersectionObserver(
        ([e]) => e.isIntersecting && !list.isFetchingNextPage && void list.fetchNextPage(),
        // A phone scrolls the grid with its sheet rather than on its own.
        { root: grid.scrollHeight > grid.clientHeight ? grid : null, rootMargin: "800px 0px" },
      );
      watch.observe(el);
      return () => watch.disconnect();
    },
  );
  return (
    <div
      ref={grid}
      role="group"
      aria-label={props.label}
      // Rows as tall as their tiles: WebKit would squeeze auto rows of clipped tiles into the max height.
      class={[
        "grid auto-rows-max grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-1.5",
        SCROLLS,
      ]}
    >
      {props.upload}
      <For
        each={items()}
        keyed={(m) => m.id}
        fallback={
          <Empty compact class="col-span-full py-8">
            {`No ${props.label.toLowerCase()} ${props.filter.q || props.filter.verdict ? "match." : "yet."}`}
          </Empty>
        }
      >
        {(m) => {
          const at = () => slotOf().get(m().id) ?? -1;
          return (
            <button
              type="button"
              aria-label={m().title || `Picture ${m().id}`}
              aria-pressed={at() >= 0 ? "true" : "false"}
              onClick={() => props.onPick(m())}
              onKeyDown={(e) => {
                if (e.key !== " ") return;
                e.preventDefault();
                props.onPreview(m().id);
              }}
              onKeyUp={(e) => e.key === " " && e.preventDefault()}
              style={{ background: placeholderOf(m()) }}
              class="relative aspect-square overflow-hidden rounded-md bg-media no-callout outline-offset-2 aria-pressed:outline-2 aria-pressed:outline-foreground"
            >
              <img src={thumbUrl(m())} alt="" decoding="async" class="size-full object-cover" />
              <Show when={at() >= 0}>
                <span class="tick absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-foreground text-xs text-background tabular-nums">
                  {at() + 1}
                </span>
              </Show>
            </button>
          );
        }}
      </For>
      <div ref={(el) => setMore(el)} class="col-span-full h-px" />
    </div>
  );
}
