import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import { columnsOn } from "../../lib/columns";
import { attached } from "../../lib/ref";
import { createVirtualizer } from "../../lib/virtual";
import { fadeIn } from "../../theme/motion";
import { ContextMenu } from "../../ui/context-menu";
import { createPlaced, Masonry } from "../browse/masonry";
import type { Reddit } from "./reddit-actions";
import { PostCard, PostTile, rememberShape, shapeOf, shapeVersion } from "./reddit-cards";
import { cameBack, flush, path, prefs, spot } from "./reddit-state";

const FEED_GAP = 16;
const MAX_MEASURED = 2000;
/** Measured Feed card heights by post ID and width bucket, kept across Back navigations. */
const measured = new Map<string, number>();
const measureKey = (id: string, width: number) =>
  `${id}:${Math.round(Math.min(width || 672, 672))}`;

const tileRatio = (p: RedditPost, square: boolean) => {
  if (square) return 1;
  const first = p.media?.[0];
  const hasPicture = Boolean(first?.thumbnail || p.preview);
  return hasPicture ? Math.max(0.5, Math.min(2, shapeOf(first) ?? 0.8)) : 1.2;
};

const feedEstimate = (p: RedditPost, width: number) => {
  const cardWidth = Math.max(240, Math.min(width || 672, 672));
  const first = p.media?.[0];
  if (first) {
    const ratio = Math.max(0.75, Math.min(2, shapeOf(first) ?? 1));
    return Math.round(148 + cardWidth / ratio);
  }
  return p.text || p.link ? 220 : 132;
};

/**
 * Posts in the layout chosen, virtualised across Masonry, Grid and Feed so long Reddit sessions
 * keep a bounded DOM and release offscreen images and video players.
 */
export function Posts(props: {
  posts: RedditPost[];
  reddit: Reddit;
  selected?: ReadonlySet<string>;
  onSelect: (ids: ReadonlySet<string>) => void;
  onOpen: (post: RedditPost, index?: number) => void;
}) {
  let frame: HTMLElement | undefined;
  createEffect(
    () => [path(), spot().show, prefs.display] as const,
    ([at, show], before) => {
      if (!(before && (before[0] !== at || before[1] !== show) && cameBack()) && frame)
        fadeIn(frame);
    },
  );

  const placed = createPlaced();
  const { box, scroller } = placed;

  // Virtualised Feed with per-post measured heights so offscreen PostCards & videos unmount cleanly.
  const [measureTick, setMeasureTick] = createSignal(0);
  let measureFrame = 0;
  onCleanup(() => cancelAnimationFrame(measureFrame));
  const noteHeight = (id: string, h: number) => {
    const rounded = Math.round(h);
    const key = measureKey(id, box().width);
    if (rounded <= 0 || Math.abs((measured.get(key) ?? 0) - rounded) <= 4) return;
    if (measured.has(key)) measured.delete(key);
    else if (measured.size >= MAX_MEASURED) measured.delete(measured.keys().next().value!);
    measured.set(key, rounded);
    measureFrame ||= requestAnimationFrame(() => {
      measureFrame = 0;
      setMeasureTick((n) => n + 1);
    });
  };
  const feedSizes = createMemo(() => {
    if (prefs.display !== "feed") return [];
    measureTick();
    const width = box().width;
    return props.posts.map(
      (p) => (measured.get(measureKey(p.id, width)) ?? feedEstimate(p, width)) + FEED_GAP,
    );
  });
  const feedTotal = createMemo(() =>
    Math.max(0, feedSizes().reduce((sum, n) => sum + n, 0) - FEED_GAP),
  );
  const feedRows = createVirtualizer(scroller, () => ({
    sizes: feedSizes(),
    scrollMargin: box().top,
  }));
  const feedList = createMemo(() => {
    const posts = props.posts;
    const margin = box().top;
    return feedRows.items().flatMap((r) => {
      const post = posts[r.index];
      return post ? [{ post, start: r.start - margin }] : [];
    });
  });

  let last = "";
  const select = (p: RedditPost, range = false) => {
    const next = new Set(props.selected);
    const ids = props.posts.map((x) => x.id);
    const from = ids.indexOf(last),
      to = ids.indexOf(p.id);
    if (range && from >= 0)
      for (const id of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(id);
    else if (!next.delete(p.id)) next.add(p.id);
    last = p.id;
    props.onSelect(next);
  };
  // The modifier keys of the press a tile's click reports.
  let keys = { range: false, toggle: false };
  const press = (p: RedditPost, index?: number) =>
    props.selected || keys.range || keys.toggle ? select(p, keys.range) : props.onOpen(p, index);
  const [target, setTarget] = createSignal<RedditPost>();
  const card = (p: () => RedditPost) => ({
    get post() {
      return p();
    },
    get reddit() {
      return props.reddit;
    },
    get selecting() {
      return !!props.selected;
    },
    get selected() {
      return !!props.selected?.has(p().id);
    },
    onOpen: () => press(p()),
  });
  const menu = (p: RedditPost) => props.reddit.menu(p, 0, { onSelect: () => select(p) });
  return (
    <ContextMenu items={() => (target() ? menu(target()!) : [])}>
      <div
        ref={(el: HTMLElement) => {
          frame = el;
          placed.ref(el);
          el.addEventListener(
            "click",
            (e) => (keys = { range: e.shiftKey, toggle: e.metaKey || e.ctrlKey }),
            { capture: true },
          );
          // Ahead of the menu, which opens for the post under the press and nowhere else.
          el.addEventListener("contextmenu", (e) => {
            const id = (e.target as HTMLElement).closest<HTMLElement>("[data-post]")?.dataset.post;
            const post = props.posts.find((p) => p.id === id);
            if (!post || (e.target as HTMLElement).closest("a:not([data-card])"))
              return void e.stopPropagation();
            setTarget(post);
          });
        }}
      >
        <Show
          when={prefs.display === "feed"}
          fallback={
            <Masonry
              items={props.posts}
              keyOf={(p) => p.id}
              placed={placed}
              columns={columnsOn(prefs.columns)}
              flush={flush()}
              square={prefs.display === "grid"}
              height={(p, lane) => {
                shapeVersion();
                return Math.max(80, lane / tileRatio(p, prefs.display === "grid"));
              }}
              thumbnail={(p) => p.media?.[0]?.thumbnail || p.preview}
              onShape={(p, ratio) => {
                const first = p.media?.[0];
                if (first?.thumbnail) rememberShape(first.path, ratio);
              }}
            >
              {(p) => <PostTile {...card(p)} square={prefs.display === "grid"} fill />}
            </Masonry>
          }
        >
          <div class="relative mx-auto w-full max-w-2xl" style={{ height: `${feedTotal()}px` }}>
            <For each={feedList()} keyed={(item) => item.post.id}>
              {(item) => {
                const p = () => item().post;
                return (
                  <div
                    class="absolute inset-x-0 top-0"
                    style={{ transform: `translateY(${item().start}px)` }}
                    ref={attached((el: HTMLDivElement) => {
                      const id = item().post.id;
                      const ro = new ResizeObserver(() =>
                        noteHeight(id, el.getBoundingClientRect().height),
                      );
                      ro.observe(el);
                      return () => ro.disconnect();
                    })}
                  >
                    <PostCard {...card(p)} onOpenAt={(i) => press(p(), i)} />
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </ContextMenu>
  );
}
