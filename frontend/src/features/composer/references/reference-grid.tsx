import { Eye } from "lucide";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import { useFirstFrame } from "../../../lib/screen/reveal";
import { duration } from "../../../lib/values/format";
import { useMediaList } from "../../../queries/media/media";
import { Ring, Tick } from "../../../ui/bars/selection-bar";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { PILL, SQUARE } from "../../../ui/media/tile-corners";
import { More } from "../../../ui/pages/load-more";
import { SCROLLS } from "../../../ui/pickers/picker-columns";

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
 * swept once let go. A tile's tick shows once picked or hovered, always on a touch screen. Arrow
 * keys move between tiles; Space or a tile's corner button previews one.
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
  // The last item tapped, by ID: others may arrive before it meanwhile.
  let anchor = 0;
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
    anchor = items()[s.to].id;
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
    const from = items().findIndex((x) => x.id === anchor);
    if (e.shiftKey && from >= 0 && from !== i) props.onPick(run(from, i), add);
    else props.onPick([m], add);
    anchor = m.id;
  };
  const move = (e: KeyboardEvent, i: number) => {
    const by = KEYS[e.key];
    if (!by) return;
    e.preventDefault();
    const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
    const to = i + (by === "row" ? (e.key === "ArrowUp" ? -columns : columns) : by);
    grid.querySelector<HTMLElement>(`[data-index="${to}"]`)?.focus();
  };
  let grid!: HTMLDivElement;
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
        "grid auto-rows-max grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-1.5 select-none",
        SCROLLS,
      ]}
    >
      <For
        each={items()}
        keyed={(m) => m.id}
        fallback={
          <Empty compact class="col-span-full py-8">
            {props.filter.q || props.filter.verdict ? "No Matches" : `No ${props.label}`}
          </Empty>
        }
      >
        {(m, i) => {
          const at = () => slotOf().get(m().id) ?? -1;
          const on = () => (swept(i()) ? sweep()!.add : at() >= 0);
          const blocked = () => at() < 0 && !!props.full;
          return (
            <div
              // Out of view it isn't laid out or painted: a picker holds thousands once scrolled.
              class={[
                "group relative aspect-square overflow-hidden rounded-tile bg-media transition-opacity duration-(--duration-fast) [contain-intrinsic-size:auto_6.5rem] [content-visibility:auto] after:pointer-events-none after:absolute after:inset-0 after:rounded-tile after:ring-1 after:ring-on-media/10 after:ring-inset",
                { "opacity-40": blocked() },
              ]}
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
                // Its ring is its own rather than the tile's through `:has()`, which tests every change in each tile.
                class="relative size-full cursor-pointer no-callout outline-none after:pointer-events-none after:absolute after:inset-0 after:z-1 after:rounded-tile focus-visible:after:status-focused-inset aria-disabled:cursor-not-allowed"
              >
                <img
                  src={thumbUrl(m())}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  draggable="false"
                  class="size-full object-cover"
                />
                <Tick
                  hover
                  square
                  on={on()}
                  n={props.numbered && at() >= 0 && !swept(i()) ? at() + 1 : undefined}
                />
                <Show when={on()}>
                  <Ring />
                </Show>
              </button>
              <Show when={m().kind === "video" && m().duration}>
                <span
                  class={`pointer-events-none absolute bottom-(--tile-inset) left-(--tile-inset) ${PILL}`}
                >
                  {duration(m().duration)}
                </span>
              </Show>
              <Show when={props.onPreview}>
                <button
                  type="button"
                  aria-label={`Preview ${m().title || `Picture ${m().id}`}`}
                  title={`Preview ${m().title || `Picture ${m().id}`}`}
                  onClick={() => props.onPreview!(m())}
                  class="absolute right-0 bottom-0 z-1 grid cursor-pointer place-items-end p-(--tile-inset) text-on-media outline-none pointer-coarse:size-11 [&:focus-visible>span]:status-focused-field"
                >
                  <span class={SQUARE}>
                    <Icon of={Eye} />
                  </span>
                </button>
              </Show>
            </div>
          );
        }}
      </For>
      <div class="col-span-full">
        {/* A phone scrolls the grid with its sheet rather than on its own. */}
        <More query={list} root={() => (grid.scrollHeight > grid.clientHeight ? grid : null)} />
      </div>
    </div>
  );
}
