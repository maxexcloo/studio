import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { queries, useVerdict } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { useRemembered } from "../auth/useRemembered";
import type { Layout } from "./CompareHeader";
import { type Comparison, type Side, sidesOf, useCompareActions } from "./comparisons";

export type ShownSide = Side & { index: number; item?: StoreMedia };

/**
 * A comparison's sides with their media, the layout and the selected side: the winner, else the
 * first with media. Split shows a pair of finished images that keeps the selected side in it.
 */
export function useComparisonSides(comparison: Comparison, phone: boolean) {
  const media = useQueries({
    queries: sidesOf(comparison).flatMap((side) =>
      side.mediaId === undefined ? [] : [queries.item(side.mediaId)],
    ),
  });
  const items = new Map(media.flatMap(({ data }) => (data ? [[data.id, data]] : [])));
  const sides: ShownSide[] = sidesOf(comparison).map((side, index) => ({
    ...side,
    index,
    item: side.mediaId === undefined ? undefined : items.get(side.mediaId),
  }));
  const shown = sides.flatMap((side) => (side.item && !side.item.deletedAt ? [side.item] : []));
  const images = sides.filter((side) => side.item?.kind === "image" && !side.item.deletedAt);
  const canSplit = images.length >= 2;
  const [saved, setLayout] = useRemembered<Layout | null>("compare-layout", null);
  const layout: Layout =
    saved && (saved !== "split" || canSplit) ? saved : phone ? "scroll" : "side";
  const [selected, setSelected] = useState<number>();
  const [pair, setPair] = useState<[string, string]>();
  const winner = sides.findIndex(
    (side) => side.mediaId !== undefined && side.mediaId === comparison.winnerId,
  );
  const initial =
    winner >= 0
      ? winner
      : Math.max(
          0,
          sides.findIndex((side) => side.item),
        );
  const current = Math.min(selected ?? initial, Math.max(0, sides.length - 1));
  const first = images.find((side) => side.key === pair?.[0]) ?? images[0];
  const others = images.filter((side) => side !== first);
  const second = others.find((side) => side.key === pair?.[1]) ?? others[0];
  const active =
    layout === "split" && first && second && current !== first.index && current !== second.index
      ? first.index
      : current;
  /** Selects a side; in Split, a side outside the pair takes the second place. */
  const select = (index: number) => {
    const side = sides[index];
    if (
      layout === "split" &&
      first &&
      side &&
      side !== first &&
      side !== second &&
      images.includes(side)
    )
      setPair([first.key, side.key]);
    setSelected(index);
  };
  const changeLayout = (next: Layout) => {
    const side = sides[active];
    if (
      next === "split" &&
      first &&
      side &&
      side !== first &&
      side !== second &&
      images.includes(side)
    )
      setPair([first.key, side.key]);
    setLayout(next);
  };
  const actions = useCompareActions();
  const verdict = useVerdict();
  /** Picks the side as the winner, liking it, or clears it when it already won. */
  const pick = (index: number) => {
    const side = sides[index];
    if (!side?.item || side.item.deletedAt || actions.winner.isPending) return;
    select(index);
    const won = comparison.winnerId === side.item.id;
    const item = side.item;
    actions.winner.mutate(
      { id: comparison.id, mediaId: won ? null : item.id },
      {
        onSuccess: () => {
          if (!won && item.verdict !== "like") verdict.mutate({ id: item.id, verdict: "like" });
        },
      },
    );
  };
  return {
    sides,
    shown,
    images,
    canSplit,
    layout,
    changeLayout,
    active,
    select,
    setSelected,
    pair: first && second ? ([first, second] as const) : undefined,
    setPair: (pair: [ShownSide, ShownSide], chosen: ShownSide) => {
      setPair([pair[0].key, pair[1].key]);
      setSelected(chosen.index);
    },
    pick,
    picking: actions.winner.isPending,
  };
}

export type Sides = ReturnType<typeof useComparisonSides>;
