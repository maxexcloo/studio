import { SquareCheck } from "lucide";
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";

import { desktop } from "../../lib/viewport";
import { createVirtualizer } from "../../lib/virtual";
import { useCancel, useRetry } from "../../queries/jobs";
import { modelName, type Model } from "../../queries/models";
import { Icon } from "../../ui/icon";
import { useItemActions } from "./actions";
import { ContextMenu } from "./context-menu";
import { useGridInput } from "./grid-input";
import { cellKey, HEADING, layout, TARGET, type Cell, type Row } from "./layout";
import { pinch } from "./pinch";
import { useSelectionMenu } from "./selection-menu";
import { selecting, selection, type Kind } from "./state";
import { Lines, Tile } from "./tile";
import { WorkTile } from "./work-tile";

type GridProps = {
  kind: Kind;
  cells: Cell[];
  days: boolean;
  tile: "s" | "m" | "l";
  captions: boolean;
  /** A pinch asks for a smaller (-1) or larger (1) tile size. */
  onZoom: (by: -1 | 1) => void;
  previews: (job: number) => Record<number, string>;
  /** Model names for captions; the line under a tile by item id. */
  models?: Model[];
  lines: ReadonlyMap<number, string>;
  scroller: HTMLElement;
  /** Asks for the next page as the end comes near. */
  onEnd: () => void;
  /** Asks for newer items as the start comes near; a date jump pages them in above. */
  onStart?: () => void;
  /** Holds the first tile in place even at the top, while items load above it. */
  holdTop?: boolean;
  /** Exposes the rows, for the date scrubber's jumps. */
  ref?: (api: { rows: () => Row[]; scrollToDay: (day: string) => boolean }) => void;
};

const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;

/**
 * The virtualised justified grid. One delegated handler serves every tile: a tap opens the viewer
 * at once (or selects while selecting), a phone hold starts selecting, and the context menu acts
 * on the tile it was opened on.
 */
export function Grid(props: GridProps) {
  const actions = useItemActions(),
    cancel = useCancel(),
    retry = useRetry();
  const [width, setWidth] = createSignal(0);
  const [margin, setMargin] = createSignal(0);
  const built = createMemo(() =>
    width()
      ? layout(
          props.cells,
          width(),
          TARGET[props.tile][desktop() ? 1 : 0],
          props.days ? HEADING[desktop() ? 1 : 0] : 0,
          props.lines,
        )
      : { rows: [], height: 0 },
  );
  const rows = () => built().rows;
  const sizes = createMemo(() =>
    rows().map((r, i) => (rows()[i + 1]?.top ?? built().height) - r.top),
  );
  const order = createMemo(() =>
    props.cells.flatMap((c) => (c.type === "media" ? [c.item.id] : [])),
  );
  let grid!: HTMLDivElement;
  const virtual = createVirtualizer(
    () => props.scroller,
    () => ({ sizes: sizes(), scrollMargin: margin() }),
  );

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
      rows,
      scrollToDay: (day) => {
        const row = rows().find((r) => r.type === "heading" && r.day === day);
        if (row) props.scroller.scrollTo({ top: row.top + margin() });
        return !!row;
      },
    });
  });

  createEffect(
    () => virtual.items()[0]?.index ?? 0,
    (first) => {
      if (first < 4 && props.scroller.scrollTop > 0) props.onStart?.();
    },
  );
  createEffect(
    () => virtual.items().at(-1)?.index ?? 0,
    (last) => {
      if (last > untrack(rows).length - 8) props.onEnd();
    },
  );

  // New results arrive above: keep the first tile in view where it was, so the grid holds its place.
  let anchor: { id: number; offset: number } | undefined;
  const remember = () => {
    const top = props.scroller.scrollTop - margin(),
      list = rows();
    // Rows run top-down, so a binary search finds the first in view; this runs on every scroll.
    let lo = 0,
      hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].top + list[mid].height > top) hi = mid;
      else lo = mid + 1;
    }
    while (lo < list.length && list[lo].type !== "tiles") lo++;
    const row = top > 0 || props.holdTop ? list[lo] : undefined;
    const first =
      row?.type === "tiles" ? row.tiles.find((t) => t.cell.type === "media") : undefined;
    anchor =
      first && first.cell.type === "media"
        ? { id: first.cell.item.id, offset: row!.top - top }
        : undefined;
  };
  createEffect(rows, (next) => {
    const a = anchor;
    if (!a) return;
    const row = next.find(
      (r) =>
        r.type === "tiles" &&
        r.tiles.some((t) => t.cell.type === "media" && t.cell.item.id === a.id),
    );
    if (row)
      requestAnimationFrame(() => {
        const top = row.top + margin() - a.offset;
        if (Math.abs(top - props.scroller.scrollTop) > 1) props.scroller.scrollTop = top;
      });
  });
  onSettled(() => {
    props.scroller.addEventListener("scroll", remember, { passive: true });
    return () => props.scroller.removeEventListener("scroll", remember);
  });

  const item = (id: number) =>
    props.cells.find(
      (c): c is Extract<Cell, { type: "media" }> => c.type === "media" && c.item.id === id,
    )?.item;
  const selectionMenu = useSelectionMenu(() => props.kind);
  const input = useGridInput(() => props.kind, item, order);
  const { target } = input;
  return (
    <ContextMenu
      items={() =>
        selecting(props.kind)
          ? selectionMenu()
          : target()
            ? [
                {
                  label: "Select",
                  icon: icon(SquareCheck),
                  onSelect: () => input.select(target()!),
                },
                ...actions.all(target()!),
              ]
            : []
      }
    >
      <div
        ref={grid}
        {...input.handlers}
        {...pinch(props.onZoom)}
        class="relative w-full touch-pan-y [-webkit-touch-callout:none]"
        style={{ height: `${virtual.total()}px` }}
      >
        <For each={virtual.items()} keyed={false}>
          {(v) => (
            <Show when={rows()[v().index]}>
              {(row) => (
                <div
                  class="absolute inset-x-0 top-0"
                  style={{
                    transform: `translateY(${row().top}px)`,
                    height: `${row().height}px`,
                  }}
                >
                  <Show
                    when={row().type === "tiles" && (row() as Extract<Row, { type: "tiles" }>)}
                    fallback={
                      <h2 class="flex h-full items-end pb-1.5 text-sm font-medium md:pb-2">
                        {(row() as Extract<Row, { type: "heading" }>).label}
                      </h2>
                    }
                  >
                    {(r) => (
                      <>
                        <For each={r().tiles} keyed={(t) => cellKey(t.cell)}>
                          {(t) => (
                            <Show
                              when={
                                t().cell.type === "media" &&
                                (t().cell as Extract<Cell, { type: "media" }>)
                              }
                              fallback={
                                <Work
                                  cell={t().cell as Extract<Cell, { type: "work" }>}
                                  box={t().box}
                                  previews={props.previews}
                                  onStop={(id) => cancel.mutate(id)}
                                  onRetry={(id) => retry.mutate(id)}
                                />
                              }
                            >
                              {(c) => (
                                <Tile
                                  item={c().item}
                                  box={t().box}
                                  captions={props.captions}
                                  detail={
                                    props.models ? modelName(props.models, c().item.model) : ""
                                  }
                                  byDay={props.days}
                                  selecting={selecting(props.kind)}
                                  selected={selection(props.kind).has(c().item.id)}
                                />
                              )}
                            </Show>
                          )}
                        </For>
                        <Lines tiles={r().tiles} lines={props.lines} />
                      </>
                    )}
                  </Show>
                </div>
              )}
            </Show>
          )}
        </For>
      </div>
    </ContextMenu>
  );
}

function Work(props: {
  cell: Extract<Cell, { type: "work" }>;
  box: { left: number; width: number; height: number };
  previews: (job: number) => Record<number, string>;
  onStop: (id: number) => void;
  onRetry: (id: number) => void;
}) {
  return (
    <WorkTile
      job={props.cell.job}
      index={props.cell.index}
      box={props.box}
      preview={
        props.cell.job.status === "running"
          ? props.previews(props.cell.job.id)[props.cell.index]
          : undefined
      }
      onStop={() => props.onStop(props.cell.job.id)}
      onRetry={() => props.onRetry(props.cell.job.id)}
      onClear={() => props.onStop(props.cell.job.id)}
    />
  );
}
