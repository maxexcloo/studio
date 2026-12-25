import { useInfiniteQuery } from "@tanstack/solid-query";
import { Layers } from "lucide";
import { createSignal, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { queries } from "../../data/core";
import { count } from "../../lib/format";
import { queryClient } from "../../queries/client";
import { Icon } from "../../ui/icon";
import { PILL } from "../../ui/tile-corners";
import { choices, pile, setPile, type Kind } from "./state";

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

/** The comparison a tile stands for (View › Comparisons): its address, for Open Comparison. */
export const comparisonOf = (m: StoreMedia) =>
  choices(m.kind as Kind).view === "comparisons" && m.comparisonId
    ? `/compare/${m.comparisonId}`
    : undefined;

/** The chat an item came from, as the gallery narrows to it; none for Iterate's or another origin's. */
export const chatOf = (m: StoreMedia) =>
  m.origin === "chat" && m.originRef && !m.originRef.startsWith("trail:")
    ? { origin: ["chat"], ref: m.originRef, title: m.originDetail }
    : undefined;

/** Deals a folded run, chat or comparison out in place in the grid, or folds it again when it is the one open. */
export function togglePile(m: StoreMedia) {
  const kind = m.kind as Kind;
  setPile(kind, pile(kind)?.id === m.id ? undefined : m);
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
 * The take of a run, chat or comparison under the pointer, oldest at the left. They are the stack's own list,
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
          : comparisonOf(props.item)
            ? { "comparison-id": String(props.item.comparisonId) }
            : { set: String(props.item.setId) }),
      }),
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
