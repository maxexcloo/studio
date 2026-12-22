import { Eye } from "lucide";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { placeholderOf, thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { duration } from "../../lib/format";
import { useFirstFrame } from "../../lib/reveal";
import { useMediaList } from "../../queries/media";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Ring, Tick } from "../../ui/selection-bar";
import { SCROLLS } from "./picker";

/** Items mounted with the picker, about a screenful; the rest follow its first frame. */
const OPENING = 24;
const KEYS: Record<string, number | "row"> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: "row",
  ArrowDown: "row",
};

/**
 * The items to pick from, named by what they are, as gallery tiles: a tap picks or takes back one,
 * Shift picks the run from the last one tapped, and a mouse dragged across tiles picks the run
 * swept once let go. Arrow keys move between tiles; Space or a tile's corner button previews one.
 */
export function Grid(props: {
  label: string;
  filter: {
    kind?: string;
    origin?: string;
    q?: string;
    sort?: string;
    verdict?: string;
    seed?: string;
  };
  picked: number[];
  /** Numbers the ticks, where the order of what is picked matters. */
  numbered?: boolean;
  /** Every slot is filled, so an item not yet picked can't be. */
  full?: boolean;
  /** Where the list was last scrolled to, which it returns to, and what hears of its scrolling. */
  top?: number;
  onTop?: (top: number) => void;
  /** Picks the items, or takes them back. */
  onPick: (items: StoreMedia[], add: boolean) => void;
  /** Shows an item at full size, from its tile's corner or with Space. */
  onPreview?: (m: StoreMedia) => void;
}) {
  const list = useMediaList(() => props.filter);
  const framed = useFirstFrame();
  const items = createMemo(() => (framed() ? list.items() : list.items().slice(0, OPENING)));
  const slotOf = createMemo(() => new Map(props.picked.map((id, i) => [id, i])));
  const picked = (m: StoreMedia) => slotOf().has(m.id);
  // The run a mouse is sweeping, shown as it would end; it is picked once let go.
  const [sweep, setSweep] = createSignal<{ from: number; to: number; add: boolean } | null>(null);
  let anchor = -1;
  const run = (a: number, b: number) => items().slice(Math.min(a, b), Math.max(a, b) + 1);
  const swept = (i: number) => {
    const s = sweep();
    return !!s && s.from !== s.to && i >= Math.min(s.from, s.to) && i <= Math.max(s.from, s.to);
  };
  const indexOf = (e: Event) =>
    Number((e.target as Element).closest<HTMLElement>("[data-index]")?.dataset.index ?? -1);
  const release = () => {
    const s = sweep();
    if (!s) return;
    setSweep(null);
    if (s.from === s.to) return;
    anchor = s.to;
    props.onPick(run(s.from, s.to), s.add);
  };
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);
  onCleanup(() => {
    window.removeEventListener("pointerup", release);
    window.removeEventListener("pointercancel", release);
  });
  const tap = (e: MouseEvent, i: number) => {
    const m = items()[i];
    const add = !picked(m);
    if (add && props.full) return;
    if (e.shiftKey && anchor >= 0 && anchor !== i) props.onPick(run(anchor, i), add);
    else props.onPick([m], add);
    anchor = i;
  };
  const move = (e: KeyboardEvent, i: number) => {
    const by = KEYS[e.key];
    if (!by) return;
    e.preventDefault();
    const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
    const to = i + (by === "row" ? (e.key === "ArrowUp" ? -columns : columns) : by);
    grid.querySelector<HTMLElement>(`[data-index="${to}"]`)?.focus();
  };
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
  // The place is taken up once the items the list already held are back.
  createEffect(framed, (on) => {
    if (on && props.top) grid.scrollTop = props.top;
  });
  return (
    <div
      ref={grid}
      role="group"
      aria-label={props.label}
      onScroll={(e) => props.onTop?.(e.currentTarget.scrollTop)}
      onPointerDown={(e) => {
        const i = indexOf(e);
        if (e.pointerType === "touch" || e.button || e.shiftKey || i < 0) return;
        setSweep({ from: i, to: i, add: !picked(items()[i]) });
      }}
      onPointerOver={(e) => {
        const s = sweep(),
          i = indexOf(e);
        if (s && i >= 0 && i !== s.to) setSweep({ ...s, to: i });
      }}
      // Rows as tall as their tiles: WebKit would squeeze auto rows of clipped tiles into the max height.
      class={[
        "grid auto-rows-max grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-1.5 select-none",
        SCROLLS,
      ]}
    >
      <For
        each={items()}
        keyed={(m) => m.id}
        fallback={
          <Empty compact class="col-span-full py-8">
            {`No ${props.label.toLowerCase()} ${props.filter.q || props.filter.verdict ? "match." : "yet."}`}
          </Empty>
        }
      >
        {(m, i) => {
          const at = () => slotOf().get(m().id) ?? -1;
          const on = () => (swept(i()) ? sweep()!.add : at() >= 0);
          const blocked = () => at() < 0 && !!props.full;
          return (
            <div
              style={{ background: placeholderOf(m()) }}
              class="relative aspect-square overflow-hidden rounded-tile bg-media transition-opacity duration-(--duration-fast) after:pointer-events-none after:absolute after:inset-0 after:rounded-tile after:ring-1 after:ring-on-media/10 after:ring-inset has-[[data-index]:focus-visible]:ring-2 has-[[data-index]:focus-visible]:ring-focus has-[[data-index][aria-disabled]]:opacity-40"
            >
              <button
                type="button"
                data-index={i()}
                aria-label={m().title || `Picture ${m().id}`}
                aria-pressed={at() >= 0 ? "true" : "false"}
                aria-disabled={blocked() ? "true" : undefined}
                onClick={(e) => tap(e, i())}
                onKeyDown={(e) => {
                  if (e.key !== " ") return move(e, i());
                  e.preventDefault();
                  props.onPreview?.(m());
                }}
                onKeyUp={(e) => e.key === " " && e.preventDefault()}
                class="size-full cursor-pointer no-callout outline-none aria-disabled:cursor-not-allowed"
              >
                <img
                  src={thumbUrl(m())}
                  alt=""
                  decoding="async"
                  draggable="false"
                  class="size-full object-cover"
                />
                <Tick
                  on={on()}
                  n={props.numbered && at() >= 0 && !swept(i()) ? at() + 1 : undefined}
                />
                <Show when={on()}>
                  <Ring />
                </Show>
              </button>
              <Show when={m().kind === "video" && m().duration}>
                <span class="pointer-events-none absolute bottom-(--tile-inset) left-(--tile-inset) rounded-xl bg-scrim px-2 py-0.75 text-xs leading-4 font-medium text-on-media tabular-nums">
                  {duration(m().duration)}
                </span>
              </Show>
              <Show when={props.onPreview}>
                <button
                  type="button"
                  aria-label={`Preview ${m().title || `Picture ${m().id}`}`}
                  title={`Preview ${m().title || `Picture ${m().id}`}`}
                  onClick={() => props.onPreview!(m())}
                  class="absolute right-0 bottom-0 z-1 grid cursor-pointer place-items-end p-(--tile-inset) text-on-media outline-none pointer-coarse:size-11 [&:focus-visible>span]:ring-2 [&:focus-visible>span]:ring-focus"
                >
                  <span class="grid size-7 place-items-center rounded-full bg-scrim">
                    <Icon of={Eye} />
                  </span>
                </button>
              </Show>
            </div>
          );
        }}
      </For>
      <div ref={(el) => setMore(el)} class="col-span-full h-px" />
    </div>
  );
}
