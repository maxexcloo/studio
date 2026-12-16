import { SquareCheck } from "lucide";
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { modelName as readable } from "../../data/core";
import { nextScrollFrame, onScrollFrame } from "../../lib/scroll-frame";
import { desktop } from "../../lib/viewport";
import { createVirtualizer } from "../../lib/virtual";
import { type Model } from "../../queries/models";
import { ContextMenu } from "../../ui/context-menu";
import { Icon } from "../../ui/icon";
import { useItemActions } from "./actions";
import type { Differs } from "./differences";
import { useGridInput } from "./grid-input";
import { BAND, HEADING, layout, TARGET, type Box, type Cell, type Layout } from "./layout";
import { fonts, lineRows } from "./line-rows";
import { group } from "./menu-parts";
import { registerReveal } from "./reveal";
import { useSelectionMenu } from "./selection-menu";
import { selecting, selection } from "./selection-state";
import { createSettled } from "./settled";
import { type Kind } from "./state";
import { Lines, Tile } from "./tile";
import { useTileDetails } from "./tile-details";

type GridProps = {
  kind: Kind;
  cells: Cell[];
  days: boolean;
  tile: "s" | "m" | "l";
  captions: boolean;
  /** Days too small for a row share one. */
  compactDays: boolean;
  /** Model names for captions; the line under a tile by item id. */
  models?: Model[];
  lines: ReadonlyMap<number, string>;
  /** What each tile differs in from its run, for a phone's badge and Details. */
  differs: ReadonlyMap<number, Differs>;
  /** Upscales in progress, by the item they upscale. */
  upscaling: ReadonlyMap<number, StoreJob>;
  scroller: HTMLElement;
  /** Asks for the next page as the end comes near. */
  onEnd: () => void;
  /** Asks for newer items as the start comes near; a date jump pages them in above. */
  onStart?: () => void;
  /** Holds the first tile in place even at the top, while items load above it. */
  holdTop?: boolean;
  /** Exposes the rows, for the date scrubber's jumps. */
  ref?: (api: { scrollToDay: (day: string) => boolean }) => void;
};

const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;

type Placed = { item: StoreMedia; box: Box };
const EMPTY = layout([], 0, 1, 0);

/**
 * The virtualised masonry grid. One delegated handler serves every tile: a tap opens the viewer
 * at once (or selects while selecting), a phone hold starts selecting, and the context menu acts
 * on the tile it was opened on.
 */
export function Grid(props: GridProps) {
  const actions = useItemActions();
  const [width, setWidth] = createSignal(0);
  const [margin, setMargin] = createSignal(0);
  // Tiles within the first screen load first; read once, as reading it can force a layout.
  const fold = innerHeight;
  const cells = createSettled(() => props.cells),
    lines = createSettled(() => props.lines),
    differs = createSettled(() => props.differs),
    upscaling = createSettled(() => props.upscaling),
    captions = createSettled(() => props.captions),
    compactDays = createSettled(() => props.compactDays),
    names = createSettled(() => props.models && new Map(props.models.map((m) => [m.id, m.name])));
  // Items' sizes and dates are read untracked: they never change, and subscribing to each would
  // make every page's arrival settle them all.
  let font = 0;
  const built = createMemo((prev?: Layout) => {
    if (!width()) return EMPTY;
    // Lines measured in the fallback font are measured afresh.
    const kept = font === (font = fonts()) ? prev : undefined;
    const args = [
      cells(),
      width(),
      TARGET[props.tile][desktop() ? 1 : 0],
      props.days ? HEADING[desktop() ? 1 : 0] : 0,
      lines(),
      compactDays(),
      kept,
      lineRows,
    ] as const;
    return untrack(() => layout(...args));
  });
  const rows = () => built().rows;
  const sizes = createMemo(() => rows().map((r) => r.height));
  const order = createMemo(() => {
    const all = cells();
    return untrack(() => all.flatMap((c) => (c.type === "media" ? [c.item.id] : [])));
  });
  let grid!: HTMLDivElement;
  const virtual = createVirtualizer(
    () => props.scroller,
    () => ({ sizes: sizes(), scrollMargin: margin() }),
  );
  // Tiles render flat by item id, so a row shifting never remounts (and fades in) the tiles it
  // holds; a tile whose item and place are unchanged keeps its object, so its props don't rerun.
  let placed = new Map<number, Placed>();
  const tiles = createMemo(() => {
    const next = new Map<number, Placed>();
    for (const v of virtual.items()) {
      const row = rows()[v.index];
      for (const t of row?.tiles ?? []) {
        const item = t.cell.item,
          box = { ...t.box, top: row!.top + t.box.top },
          was = placed.get(item.id);
        const same =
          was?.item === item &&
          was.box.top === box.top &&
          was.box.left === box.left &&
          was.box.width === box.width &&
          was.box.height === box.height;
        next.set(item.id, same ? was : { item, box });
      }
    }
    placed = next;
    return [...next.values()];
  });

  onSettled(() => {
    const resize = new ResizeObserver(() => {
      setWidth(grid.clientWidth);
      setMargin(grid.offsetTop);
    });
    resize.observe(grid);
    resize.observe(props.scroller.firstElementChild!);
    return () => resize.disconnect();
  });
  onSettled(() => {
    props.ref?.({
      scrollToDay: (day) => {
        const top = built().days.get(day);
        if (top !== undefined) props.scroller.scrollTo({ top: top + margin() });
        return top !== undefined;
      },
    });
  });

  createEffect(
    () => virtual.items()[0]?.index ?? 0,
    (first) => {
      if (first < 4) nextScrollFrame(props.scroller, (top) => top > 0 && props.onStart?.());
    },
  );
  createEffect(
    () => virtual.items().at(-1)?.index ?? 0,
    (last) => {
      // Asks once the overscan reaches the last band, so the first screen loads one page.
      if (last >= untrack(rows).length - 1) props.onEnd();
    },
  );

  // New results arrive above: move the view by as much as the first tile in view moved, so the
  // grid holds its place. Appended pages move nothing, so a fling keeps going.
  let anchor: { key: number; top: number } | undefined;
  const remember = (scrolled: number) => {
    const top = scrolled - margin(),
      at = Math.floor(top / BAND);
    let first: { key: number; top: number } | undefined;
    for (const row of rows().slice(Math.max(0, at - 1), at + 2))
      for (const t of row.tiles) {
        const y = row.top + t.box.top;
        if (t.cell.type === "media" && y >= top && (!first || y < first.top))
          first = { key: t.cell.item.id, top: y };
      }
    anchor = first && (top > 0 || props.holdTop) ? first : undefined;
  };
  createEffect(built, (next) => {
    const a = anchor;
    const y = a && next.tops.get(a.key);
    if (!a || y === undefined || y === a.top) return;
    anchor = { key: a.key, top: y };
    requestAnimationFrame(() => (props.scroller.scrollTop += y - a.top));
  });
  onSettled(() => onScrollFrame(props.scroller, remember));

  const item = (id: number) =>
    cells().find(
      (c): c is Extract<Cell, { type: "media" }> => c.type === "media" && c.item.id === id,
    )?.item;
  const selectionMenu = useSelectionMenu(() => props.kind);
  const details = useTileDetails(differs);
  // Focuses a tile, scrolling it in first when it is not rendered.
  const reveal = (id: number) => {
    const tile = () => grid.querySelector<HTMLElement>(`[data-id="${id}"]`);
    if (tile()) return tile()!.focus();
    const top = built().tops.get(id);
    if (top === undefined) return;
    props.scroller.scrollTop = top + margin() - props.scroller.clientHeight / 2;
    requestAnimationFrame(() => requestAnimationFrame(() => tile()?.focus()));
  };
  // Centres the tile unless it is already in view, instantly, so the viewer's close lands on it.
  const follow = (id: number) => {
    const r = grid.querySelector<HTMLElement>(`[data-id="${id}"]`)?.getBoundingClientRect(),
      view = props.scroller.getBoundingClientRect();
    if (r && r.bottom > view.top && r.top < view.bottom) return;
    const top = built().tops.get(id);
    if (top === undefined) return;
    props.scroller.scrollTo({
      top: top + margin() - props.scroller.clientHeight / 2,
      behavior: "instant",
    });
  };
  onSettled(() => registerReveal(reveal, follow));
  const pin = (id: number) => {
    const top = built().tops.get(id);
    if (top !== undefined) anchor = { key: id, top };
  };
  const input = useGridInput(() => props.kind, item, order, reveal, pin);
  const { target } = input;
  return (
    <ContextMenu
      items={() =>
        selecting(props.kind)
          ? selectionMenu()
          : target()
            ? [
                ...(desktop() ? [] : [details.row(target()!)]),
                {
                  label: "Select",
                  icon: icon(SquareCheck),
                  onSelect: () => input.select(target()!),
                },
                ...group(actions.all(target()!)),
              ]
            : []
      }
    >
      <div
        ref={grid}
        {...input.handlers}
        class="relative w-full touch-pan-x touch-pan-y [-webkit-touch-callout:none]"
        style={{ height: `${virtual.total()}px` }}
      >
        <For each={virtual.items()} keyed={(v) => v.index}>
          {(v) => (
            <Show when={rows()[v().index]}>
              {(row) => (
                <div
                  class="absolute inset-x-0 top-0 h-0"
                  style={{ transform: `translateY(${row().top}px)` }}
                >
                  <For each={row().headings}>
                    {(h) => (
                      <h2
                        class={[
                          "absolute flex items-end pb-1.5 text-sm font-bold font-stretch-ultra-expanded md:pb-2",
                          { "inset-x-0": h.left === undefined },
                        ]}
                        style={{
                          top: `${h.top}px`,
                          height: `${h.height}px`,
                          ...(h.left === undefined
                            ? {}
                            : { left: `${h.left}px`, width: `${h.width}px` }),
                        }}
                      >
                        <span class="truncate">{h.label}</span>
                      </h2>
                    )}
                  </For>
                  <Lines tiles={row().tiles} lines={lines()} />
                </div>
              )}
            </Show>
          )}
        </For>
        <For each={tiles()} keyed={(t) => t.item.id}>
          {(t) => (
            <Tile
              item={t().item}
              box={t().box}
              captions={captions()}
              detail={names() ? names()!.get(t().item.model) || readable(t().item.model) : ""}
              byDay={props.days}
              selecting={selecting(props.kind)}
              selected={selection(props.kind).has(t().item.id)}
              eager={t().box.top < fold}
              upscale={upscaling().get(t().item.id)}
              badge={differs().get(t().item.id)?.badge}
              onStar={actions.star}
              onHide={actions.hide}
            />
          )}
        </For>
      </div>
      <details.Sheet />
    </ContextMenu>
  );
}
