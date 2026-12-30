// The folded run or chat each gallery has dealt out in place.
import { createSignal } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { type Kind, perKind } from "../../../app/gallery/gallery-state";
import { onAccountReset } from "../../../lib/saved/account-reset";

const piles = perKind(() => createSignal<StoreMedia>());

/** The folded run or chat each gallery has dealt out in place (View › Runs, View › Chats), until it folds. */
export const pile = (kind: Kind) => piles[kind][0]();

/** Deals `m` out in place, folding any other, or folds the gallery's pile without one. */
export const setPile = (kind: Kind, m?: StoreMedia) => piles[kind][1](m);

onAccountReset(() => {
  for (const [, set] of Object.values(piles)) set(undefined);
});
