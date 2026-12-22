import { useInfiniteQuery } from "@tanstack/solid-query";
import { Layers } from "lucide";
import { createSignal, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { queries } from "../../data/core";
import { count } from "../../lib/format";
import { queryClient } from "../../queries/client";
import { Icon } from "../../ui/icon";
import { PILL } from "./clip";
import { choose, setTransient, type Kind } from "./state";

/** Whether a folded list's tile stands for a run of several items. */
export const stacked = (m: StoreMedia) => (m.stack ?? 0) > 1;
export const runTitle = (m: StoreMedia) => m.setTitle || m.title || "Untitled Run";

/** Deals a stacked run out: its items show in the gallery's grid, and Back folds it again. */
export function dealOut(m: StoreMedia) {
  const kind = m.kind as Kind;
  choose(kind, { view: "all" });
  setTransient(kind, { set: { id: m.setId!, title: runTitle(m), from: "runs" } });
  window.scrollTo({ top: 0 });
}

/** How many items a stacked tile stands for. */
export const StackCount = (props: { item: StoreMedia }) => (
  <span class={PILL} aria-label={count(props.item.stack!, "Item")}>
    <Icon of={Layers} class="size-3.5 shrink-0" />
    {props.item.stack}
  </span>
);

/**
 * A stack's takes under a mouse moved along its tile's lower edge, oldest at the left. They are the
 * run's own list, read once the pointer first skims, so dealing it out finds them loaded.
 */
export function useSkim(item: () => StoreMedia) {
  const [at, setAt] = createSignal<number>();
  const takes = useInfiniteQuery(
    () => ({
      ...queries.media({ kind: item().kind, sort: "newest", set: String(item().setId) }),
      enabled: at() !== undefined,
    }),
    () => queryClient,
  );
  const shown = () => {
    const list = takes.isSuccess ? (takes.data.pages[0]?.items ?? []) : [];
    const f = at();
    return f === undefined ? undefined : list[list.length - 1 - Math.floor(f * list.length)];
  };
  const move = (e: PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const low = e.pointerType === "mouse" && e.clientY > r.bottom - r.height / 3;
    // Like and Dislike sit on that edge and keep the pointer for themselves.
    const on = low && stacked(item()) && !(e.target as HTMLElement).closest("button");
    setAt(on ? Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width)) : undefined);
  };
  return { move, leave: () => setAt(undefined), shown };
}

export const Skim = (props: { shown?: StoreMedia }) => (
  <Show when={props.shown}>
    {(m) => (
      <img
        src={thumbUrl(m())}
        alt=""
        draggable="false"
        class="absolute inset-0 size-full object-cover select-none"
      />
    )}
  </Show>
);
