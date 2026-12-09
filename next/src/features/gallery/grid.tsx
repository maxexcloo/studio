import { useNavigate } from "@solidjs/router";
import { SquareCheck } from "lucide";
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";

import type { Media } from "../../api/media";
import { burst, doubleTapper } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { createVirtualizer } from "../../lib/virtual";
import { useCancel, useRetry } from "../../queries/jobs";
import { useRating } from "../../queries/media";
import { Icon } from "../../ui/icon";
import { local } from "../settings/local";
import { viewerPath } from "../viewer/link";
import { useItemActions } from "./actions";
import { ContextMenu } from "./context-menu";
import { cellKey, layout, TARGET, type Cell, type Row } from "./layout";
import {
  selecting,
  selection,
  setSelecting,
  setSelection,
  toggleSelected,
  type Kind,
} from "./state";
import { Tile, WorkTile } from "./tile";

type GridProps = {
  kind: Kind;
  cells: Cell[];
  days: boolean;
  tile: "s" | "m" | "l";
  captions: boolean;
  previews: Record<number, string>;
  scroller: HTMLElement;
  /** Asks for the next page as the end comes near. */
  onEnd: () => void;
  /** Exposes the rows, for the date scrubber's jumps. */
  ref?: (api: { rows: () => Row[]; scrollToDay: (day: string) => boolean }) => void;
};

const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;
const HOLD_MS = 700;

/**
 * The virtualised justified grid. One delegated handler serves every tile: a tap opens the viewer
 * at once (or selects while selecting), a phone hold starts selecting, and the context menu acts
 * on the tile it was opened on.
 */
export function Grid(props: GridProps) {
  const navigate = useNavigate();
  const actions = useItemActions(),
    rating = useRating(),
    cancel = useCancel(),
    retry = useRetry();
  const [width, setWidth] = createSignal(0);
  const [margin, setMargin] = createSignal(0);
  const [target, setTarget] = createSignal<Media>();
  const built = createMemo(() =>
    width()
      ? layout(props.cells, width(), TARGET[props.tile][desktop() ? 1 : 0], props.days)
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
    () => virtual.items().at(-1)?.index ?? 0,
    (last) => {
      if (last > untrack(rows).length - 8) props.onEnd();
    },
  );

  // New results arrive above: keep the first tile in view where it was, so the grid holds its place.
  let anchor: { id: number; offset: number } | undefined;
  const remember = () => {
    const top = props.scroller.scrollTop - margin();
    const row =
      top > 0 ? rows().find((r) => r.type === "tiles" && r.top + r.height > top) : undefined;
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
  const isDouble = doubleTapper(220);
  let timer = 0,
    held = false,
    last = 0;
  const onClick = (e: MouseEvent) => {
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (!id || held) return void (held = false);
    if (selecting(props.kind) || e.metaKey || e.ctrlKey) {
      setSelecting(props.kind, true);
      if (e.shiftKey && last) {
        const ids = order(),
          a = ids.indexOf(last),
          b = ids.indexOf(id);
        setSelection(
          props.kind,
          new Set([...selection(props.kind), ...ids.slice(Math.min(a, b), Math.max(a, b) + 1)]),
        );
      } else toggleSelected(props.kind, id);
      last = id;
      return;
    }
    const m = item(id)!,
      open = () => navigate(viewerPath(m));
    if (!local.doubleTapStar) return open();
    clearTimeout(timer);
    if (!isDouble(id)) return void (timer = window.setTimeout(open, 220));
    rating.star(m);
    burst(e.clientX, e.clientY, m.verdict !== "like");
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement).dataset.id) {
      e.preventDefault();
      (e.target as HTMLElement).click();
    }
  };
  // A phone hold opens the item menu (Kobalte's long press); the tap that ends it must not open the viewer.
  let hold = 0,
    sx = 0,
    sy = 0;
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse") return;
    clearTimeout(hold);
    if (selecting(props.kind)) return e.stopPropagation();
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (!id || !e.isPrimary) return;
    sx = e.clientX;
    sy = e.clientY;
    setTarget(item(id));
    hold = window.setTimeout(() => (held = true), HOLD_MS);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8) clearTimeout(hold);
  };
  const select = (m: Media) => {
    setSelecting(props.kind, true);
    toggleSelected(props.kind, m.id);
    last = m.id;
  };
  const onContextMenu = (e: MouseEvent) => {
    const id = Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id);
    if (!id || selecting(props.kind)) return e.preventDefault();
    setTarget(item(id));
  };

  return (
    <ContextMenu
      items={() =>
        target()
          ? [
              { label: "Select", icon: icon(SquareCheck), onSelect: () => select(target()!) },
              ...actions.all(target()!),
            ]
          : []
      }
    >
      <div
        ref={grid}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => clearTimeout(hold)}
        onPointerCancel={() => clearTimeout(hold)}
        onContextMenu={onContextMenu}
        class="relative w-full [-webkit-touch-callout:none]"
        style={{ height: `${virtual.total()}px` }}
      >
        <For each={virtual.items()} keyed={false}>
          {(v) => (
            <Show when={rows()[v().index]}>
              {(row) => (
                <div
                  class="absolute inset-x-0 top-0"
                  style={{ transform: `translateY(${row().top}px)`, height: `${row().height}px` }}
                >
                  <Show
                    when={row().type === "tiles" && (row() as Extract<Row, { type: "tiles" }>)}
                    fallback={
                      <h2 class="flex h-full items-end px-2 pb-2 text-sm font-medium md:px-0">
                        {(row() as Extract<Row, { type: "heading" }>).label}
                      </h2>
                    }
                  >
                    {(r) => (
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
                                selecting={selecting(props.kind)}
                                selected={selection(props.kind).has(c().item.id)}
                              />
                            )}
                          </Show>
                        )}
                      </For>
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
  previews: Record<number, string>;
  onStop: (id: number) => void;
  onRetry: (id: number) => void;
}) {
  return (
    <WorkTile
      job={props.cell.job}
      index={props.cell.index}
      box={props.box}
      preview={props.cell.job.status === "running" ? props.previews[props.cell.index] : undefined}
      onStop={() => props.onStop(props.cell.job.id)}
      onRetry={() => props.onRetry(props.cell.job.id)}
      onClear={() => props.onStop(props.cell.job.id)}
    />
  );
}
