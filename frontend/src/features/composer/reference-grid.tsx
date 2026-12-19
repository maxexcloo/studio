import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { useRevealed } from "../../lib/reveal";
import { useMediaList } from "../../queries/media";
import { Empty } from "../../ui/empty";

const ALL = [true];

/** The items to pick from, named by what they are, with an upload tile first; picked ones show their slot number. */
export function Grid(props: {
  label: string;
  filter: { kind?: string; origin?: string; q?: string; sort?: string; verdict?: string };
  picked: number[];
  onPick: (m: StoreMedia) => void;
  /** Space previews a tile. */
  onPreview: (id: number) => void;
  upload: JSX.Element;
  /** Its height and columns, for a larger picker. */
  class?: string;
}) {
  const list = useMediaList(() => props.filter);
  const items = createMemo(() => (list.data?.pages ?? []).flatMap((p) => p.items ?? []));
  const revealed = useRevealed(() => ALL, items, 18);
  const slotOf = createMemo(() => new Map(props.picked.map((id, i) => [id, i])));
  // A signal, as a cached list can have a next page before the sentinel mounts.
  const [more, setMore] = createSignal<HTMLDivElement | null>(null, { ownedWrite: true });
  // The next page loads as the end of the list nears the scroll view.
  createEffect(
    () => [more(), list.hasNextPage] as const,
    ([el, has]) => {
      if (!el || !has) return;
      const watch = new IntersectionObserver(
        ([e]) => e.isIntersecting && !list.isFetchingNextPage && void list.fetchNextPage(),
        { rootMargin: "200px" },
      );
      watch.observe(el);
      return () => watch.disconnect();
    },
  );
  return (
    <div
      role="group"
      aria-label={props.label}
      // Rows as tall as their tiles: WebKit would squeeze auto rows of clipped tiles into the max height.
      class={[
        "grid auto-rows-max gap-1.5 overflow-y-auto",
        props.class ?? "max-h-72 grid-cols-4 md:grid-cols-5",
      ]}
    >
      {props.upload}
      <For
        each={revealed.rows(true)}
        keyed={(m) => m.id}
        fallback={
          <Empty compact class="col-span-3">
            No pictures match.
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
              class="relative aspect-square overflow-hidden rounded-md outline-offset-2 aria-pressed:outline-2 aria-pressed:outline-foreground"
            >
              <img
                src={thumbUrl(m())}
                alt=""
                loading="lazy"
                decoding="async"
                class="size-full object-cover"
              />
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
