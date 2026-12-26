import { createMemo, createSignal, For, onSettled } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { scaled, tileGap } from "../../theme/presets";
import { HEADING, layout, LINE, type Cell } from "./layout";
import { lineRows } from "./line-rows";

/**
 * Still boxes where the grid's tiles go while it loads, laid out as the grid lays them out: the
 * items' own places once they are known (`cells`), else a screen of squares.
 */
export function Skeleton(props: {
  columns: number;
  days: boolean;
  /** Whether the date scrubber takes its room beside the grid. */
  scrubber: boolean;
  compactDays?: boolean;
  cells?: Cell[];
  lines?: ReadonlyMap<number, string>;
}) {
  let el!: HTMLDivElement;
  const [size, setSize] = createSignal<{ width: number; height: number } | undefined>(undefined, {
    ownedWrite: true,
  });
  onSettled(() => {
    const resize = new ResizeObserver(() =>
      setSize({ width: el.clientWidth, height: innerHeight - el.getBoundingClientRect().top }),
    );
    resize.observe(el);
    return () => resize.disconnect();
  });
  const built = createMemo(() => {
    const s = size();
    if (!s?.width) return { height: 0, boxes: [] };
    const heading = props.days ? scaled(HEADING[desktop() ? 1 : 0]) : 0;
    const rows = Math.max(1, Math.floor((s.height - heading) / (s.width / props.columns)));
    const cells =
      props.cells ??
      Array.from({ length: rows * props.columns }, (_, i): Cell => ({
        type: "media",
        item: { id: -1 - i, width: 1, height: 1, createdAt: 0 } as StoreMedia,
      }));
    const made = layout(
      cells,
      s.width,
      props.columns,
      heading,
      props.lines,
      props.compactDays,
      undefined,
      lineRows,
      0,
      { gap: tileGap(), line: scaled(LINE), square: !desktop() },
    );
    return {
      height: made.height,
      boxes: made.resume.placed.map((p) => p.box).filter((box) => box.top < s.height),
    };
  });
  return (
    <div
      role="status"
      aria-label="Loading Gallery"
      // The grid's own margins.
      class={{
        "-mx-(--media-text-inset)": true,
        "pr-8": desktop() && props.scrubber,
        // Boxes that follow the first ones stay as they are, without fading in again.
        "animate-[fade_var(--duration-fast)_var(--ease-out)_150ms_backwards] motion-reduce:animate-none":
          !props.cells,
      }}
    >
      <div ref={el} class="relative w-full" style={{ height: `${built().height}px` }}>
        <For each={built().boxes}>
          {(box) => (
            <div
              class="absolute bg-default md:rounded-tile"
              style={{
                left: `${box.left}px`,
                top: `${box.top}px`,
                width: `${box.width}px`,
                height: `${box.height}px`,
              }}
            />
          )}
        </For>
      </div>
    </div>
  );
}
