import { SquareCheck } from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import type { RedditPost } from "../../data/plugins/reddit/queries";
import { desktop } from "../../lib/viewport";
import { viewEnter } from "../../theme/motion";
import { ContextMenu } from "../../ui/context-menu";
import { Icon } from "../../ui/icon";
import type { Reddit } from "./reddit-actions";
import { PostCard, PostTile, shapeOf } from "./reddit-cards";
import { path, prefs } from "./reddit-state";

/** A tile's least width in px, by size; a phone names its columns instead. */
const WIDTHS = { small: 150, medium: 210, large: 320 };
const PHONE = { small: 3, medium: 2, large: 1 };
const GAP = 8;

/**
 * Posts in the layout chosen. A click opens one, or while selecting, or with Shift or Cmd, selects;
 * a right click or a hold opens its menu.
 */
export function Posts(props: {
  posts: RedditPost[];
  reddit: Reddit;
  selected?: ReadonlySet<string>;
  onSelect: (ids: ReadonlySet<string>) => void;
  onOpen: (post: RedditPost, index?: number) => void;
}) {
  const [frame, setFrame] = createSignal<HTMLElement>();
  const [width, setWidth] = createSignal(0, { ownedWrite: true });
  createEffect(frame, (el) => {
    if (!el) return;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  });
  createEffect(
    () => [path(), prefs.display].join(" "),
    () => void viewEnter(frame()!),
  );
  const columns = createMemo(() =>
    desktop()
      ? Math.max(2, Math.floor((width() + GAP) / (WIDTHS[prefs.size] + GAP)))
      : PHONE[prefs.size],
  );
  // Each post goes to the shortest column once and stays there, so tiles never jump columns as more
  // load or pictures give their shapes; a new listing or column count starts over.
  let placed = new Map<string, number>(),
    heights: number[] = [],
    lead = "";
  const masonry = createMemo(() => {
    const n = columns();
    const start = props.posts[0]?.id ?? "";
    if (heights.length !== n || start !== lead) {
      placed = new Map();
      heights = Array.from({ length: n }, () => 0);
      lead = start;
    }
    const lists: RedditPost[][] = Array.from({ length: n }, () => []);
    for (const p of props.posts) {
      let at = placed.get(p.id);
      if (at === undefined) {
        at = heights.indexOf(Math.min(...heights));
        placed.set(p.id, at);
        heights[at]! += 1 / (shapeOf(p.media?.[0]) ?? 0.8) + 0.35;
      }
      lists[at]!.push(p);
    }
    return lists;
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
  const menu = (p: RedditPost) =>
    props.reddit.menu(p, 0, {
      label: "Select",
      icon: <Icon of={SquareCheck} />,
      onSelect: () => select(p),
    });
  return (
    <ContextMenu items={() => (target() ? menu(target()!) : [])}>
      <div
        ref={(el: HTMLElement) => {
          setFrame(el);
          el.addEventListener(
            "click",
            (e) => (keys = { range: e.shiftKey, toggle: e.metaKey || e.ctrlKey }),
            { capture: true },
          );
          // Ahead of the menu, which opens for the post under the press and nowhere else.
          el.addEventListener("contextmenu", (e) => {
            const id = (e.target as HTMLElement).closest<HTMLElement>("[data-post]")?.dataset.post;
            const post = props.posts.find((p) => p.id === id);
            if (!post || (e.target as HTMLElement).closest("a")) return void e.stopPropagation();
            setTarget(post);
          });
        }}
      >
        <Show
          when={prefs.display === "feed"}
          fallback={
            <Show
              when={prefs.display === "masonry"}
              fallback={
                <div
                  class="grid gap-2"
                  style={{ "grid-template-columns": `repeat(${columns()}, minmax(0, 1fr))` }}
                >
                  <For each={props.posts} keyed={(p) => p.id}>
                    {(p) => <PostTile {...card(p)} square />}
                  </For>
                </div>
              }
            >
              <div class="flex items-start gap-2">
                <For each={masonry()} keyed={false}>
                  {(list) => (
                    <div class="flex min-w-0 flex-1 flex-col gap-2">
                      <For each={list()} keyed={(p) => p.id}>
                        {(p) => <PostTile {...card(p)} square={false} />}
                      </For>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          }
        >
          <div class="mx-auto flex max-w-2xl flex-col gap-3">
            <For each={props.posts} keyed={(p) => p.id}>
              {(p) => <PostCard {...card(p)} onOpenAt={(i) => press(p(), i)} />}
            </For>
          </div>
        </Show>
      </div>
    </ContextMenu>
  );
}
