import { useInfiniteQuery } from "@tanstack/solid-query";
import { Layers } from "lucide";
import { createSignal, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { queries } from "../../data/core";
import { count } from "../../lib/format";
import { queryClient } from "../../queries/client";
import { runTitle } from "../../queries/runs";
import { Icon } from "../../ui/icon";
import { PILL } from "../../ui/tile-corners";
import { choices, choose, setTransient, type Kind } from "./state";

/** Whether a folded list's tile stands for a run, a chat or a comparison of several items. */
export const stacked = (m: StoreMedia) => (m.stack ?? 0) > 1;

/**
 * A stack reads as a pile: below its tile show the edges of two cards, each narrower and fainter,
 * with a hairline of the page between them. They take the 14 px the tile leaves at the foot of its box.
 */
export const PILE =
  "shadow-[0_2px_0_0_var(--background),0_15px_0_-8px_color-mix(in_srgb,var(--foreground)_55%,var(--background)),0_17px_0_-8px_var(--background),0_30px_0_-16px_color-mix(in_srgb,var(--foreground)_30%,var(--background))]";

/** Whether the gallery's stacks are chats (View › Chats) rather than runs. */
export const ofChats = (m: StoreMedia) => choices(m.kind as Kind).view === "chats";

/** The comparison a tile stands for and opens (View › Comparisons), whatever it holds. */
export const comparisonOf = (m: StoreMedia) =>
  choices(m.kind as Kind).view === "comparisons" && m.comparisonId
    ? `/compare/${m.comparisonId}`
    : undefined;

/** The chat an item came from, as the gallery narrows to it; none for Iterate's or another origin's. */
export const chatOf = (m: StoreMedia) =>
  m.origin === "chat" && m.originRef && !m.originRef.startsWith("trail:")
    ? { origin: ["chat"], ref: m.originRef, title: m.originDetail }
    : undefined;

/**
 * Deals a stacked run or chat out: its items show in the gallery's grid, and Back folds it again.
 * A chat's run keeps its chat, so the chip offers Whole Chat as a reply's link does.
 */
export function dealOut(m: StoreMedia) {
  const kind = m.kind as Kind;
  const from = ofChats(m) ? "chats" : "runs";
  const chat = chatOf(m);
  const narrowing = {
    ...(chat && { thread: { ...chat, from } }),
    ...(!ofChats(m) && { set: { id: m.setId!, title: runTitle(m), from } }),
  };
  choose(kind, { view: "all" });
  setTransient(kind, narrowing);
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
 * Where a mouse moved along a stacked tile's lower edge sits across it, from 0 at the left; undefined
 * anywhere else.
 */
export function useSkim(item: () => StoreMedia) {
  const [at, setAt] = createSignal<number>();
  const move = (e: PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const low = e.pointerType === "mouse" && e.clientY > r.bottom - r.height / 3;
    // Like and Dislike sit on that edge and keep the pointer for themselves.
    const on = low && stacked(item()) && !(e.target as HTMLElement).closest("button");
    setAt(on ? Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width)) : undefined);
  };
  return { at, move, leave: () => setAt(undefined) };
}

/**
 * The take of a run or chat under the pointer, oldest at the left. They are the stack's own list,
 * read once the pointer first skims, so dealing it out finds them loaded.
 */
export function Skim(props: { item: StoreMedia; at: number }) {
  const takes = useInfiniteQuery(
    () => ({
      ...queries.media({
        kind: props.item.kind,
        sort: "newest",
        ...(ofChats(props.item)
          ? { origin: ["chat"], "origin-ref": props.item.originRef }
          : { set: String(props.item.setId) }),
      }),
      enabled: !comparisonOf(props.item),
    }),
    () => queryClient,
  );
  const shown = () => {
    const list = takes.isSuccess ? (takes.data.pages[0]?.items ?? []) : [];
    return list[list.length - 1 - Math.floor(props.at * list.length)];
  };
  return (
    <Show when={shown()}>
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
}
