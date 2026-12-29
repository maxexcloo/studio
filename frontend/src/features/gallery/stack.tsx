import { useInfiniteQuery } from "@tanstack/solid-query";
import { Layers } from "lucide";
import { Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { pile, setPile, type Kind } from "../../app/gallery-state";
import { queries } from "../../data/core";
import { count } from "../../lib/format";
import { queryClient } from "../../queries/client";
import { Icon } from "../../ui/icon";
import { PILL } from "../../ui/tile-corners";
import { comparisonOf, ofChats } from "./stands-for";

/** Whether a folded list's tile stands for a run, a chat or a comparison of several items. */
export const stacked = (m: StoreMedia) => (m.stack ?? 0) > 1;

/**
 * A stack reads as a pile: below its tile show the edges of two cards, each narrower and fainter,
 * with a hairline of the page between them. They take the 14 px the tile leaves at the foot of its box.
 */
export const PILE =
  "shadow-[0_2px_0_0_var(--background),0_15px_0_-8px_color-mix(in_srgb,var(--foreground)_55%,var(--background)),0_17px_0_-8px_var(--background),0_30px_0_-16px_color-mix(in_srgb,var(--foreground)_30%,var(--background))]";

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
