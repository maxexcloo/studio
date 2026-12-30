import { Undo2 } from "lucide";
import { createSignal } from "solid-js";

import type { Page } from "../../../app/pages/pages";
import { RATING_KEYS } from "../../../lib/keys/shortcuts";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";

type ReviewTop = { id: number; createdAt: number };

/** What takes back each gallery's last Review verdict, while there is one. */
export const [reviewUndo, setReviewUndo] = createSignal<Partial<Record<Page, () => void>>>({});

/** The card currently on top of each gallery's Review deck. */
export const [reviewTop, setReviewTop] = createSignal<Partial<Record<Page, ReviewTop>>>({});

/**
 * Removes bulk-viewed items from each gallery's mounted Review deck at once; with `undo`, the deck's
 * Undo brings them back.
 */
export const [reviewDrop, setReviewDrop] = createSignal<
  Partial<Record<Page, (ids: ReadonlySet<number>, undo?: () => Promise<unknown>) => void>>
>({}, { ownedWrite: true });

/** Dream's and Review's Undo, in the toolbar after what the deck shows; greyed with nothing to undo. */
export const DeckUndo = (props: { run?: () => void }) => (
  <Button
    variant="ghost"
    label="Undo"
    keys={RATING_KEYS.undo}
    disabled={!props.run}
    onClick={() => props.run?.()}
  >
    <Icon of={Undo2} />
  </Button>
);
