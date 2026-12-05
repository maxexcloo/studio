import { Kbd, Text } from "@mantine/core";
import { useRef } from "react";
import { useMarks } from "studio-web";

import { usePhone, useTouch } from "../../ui/usePhone";
import type { MediaPicture } from "../gallery/ViewerPicture";
import { isMulti } from "./cards";
import type { DeckCard } from "./deck";

import classes from "./Deck.module.css";

/** The card's accessible name: the top one says what it asks, the next one what it is. */
export const cardLabel = (card: DeckCard, top: boolean) =>
  card.kind === "pair"
    ? top
      ? card.question!
      : "Next Comparison"
    : card.kind === "set"
      ? top
        ? card.title
        : "Next Set"
      : `${top ? "Current" : "Next"} ${card.kind === "dream" ? "Dream" : card.members[0]!.type === "video" ? "Gallery Video" : "Gallery Image"}`;

/** How to pick a comparison or set's sides with a pointer and keys, under the desktop card. */
export function DeckHint({
  card,
  picked,
  solo,
}: {
  card: DeckCard;
  picked: number[];
  solo: boolean;
}) {
  const phone = usePhone();
  const touch = useTouch();
  const count = card.members.length;
  if (phone || touch || !isMulti(card)) return null;
  const rest = count - picked.length;
  return (
    <Text size="xs" c="dimmed" className={classes.hint}>
      {picked.length ? (
        rest ? (
          `Accept passes the other ${rest === 1 ? "one" : rest}`
        ) : (
          "All picked"
        )
      ) : (
        <>
          {solo ? "" : "Click or "}
          <Kbd size="xs">1</Kbd>–<Kbd size="xs">{count}</Kbd> to pick ·{" "}
          {solo ? (
            <>
              <Kbd size="xs">Esc</Kbd> side by side
            </>
          ) : (
            <>
              <Kbd size="xs">Z</Kbd> one at a time
            </>
          )}
        </>
      )}
    </Text>
  );
}

/** Marks a result viewed once it has shown on the deck. */
export function useMarkDisplayed() {
  const marks = useMarks();
  const sent = useRef(new Set<number>());
  return (item: MediaPicture) => {
    const { id, viewedAt } = item.media;
    if (viewedAt !== undefined || sent.current.has(id)) return;
    sent.current.add(id);
    marks.mutate({ id, marks: { viewed: true } });
  };
}
