import { Kbd, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { type ComponentProps, useRef, useState } from "react";
import { queries, useMarks } from "studio-web";

import { usePhone, useTouch } from "../../ui/usePhone";
import { MediaDetails } from "../gallery/MediaDetails";
import { useUpscaleShown } from "../gallery/upscale";
import { ViewerDetails } from "../gallery/ViewerDetails";
import { type MediaPicture, mediaPicture } from "../gallery/ViewerPicture";
import { useProfiles } from "../generation/composer/models";
import { isMulti } from "./cards";
import type { DeckCard } from "./deck";
import { DreamWhy } from "./DreamWhy";
import { resultHeading } from "./heading";

import classes from "./Deck.module.css";

/** The card's accessible name: the top one says what it asks, the next one what it is. */
export const cardLabel = (card: DeckCard, top: boolean) =>
  card.kind === "set"
    ? top
      ? card.title
      : "Next Set"
    : `${top ? "Current" : "Next"} ${card.kind === "dream" ? "Dream" : card.members[0]!.type === "video" ? "Gallery Video" : "Gallery Image"}`;

/** How to pick a set's members with a pointer and keys, under the desktop card. */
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
          `Accept discards the other ${rest === 1 ? "one" : rest}`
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

/** Details for the result shown: why Dream made it, then the result's own details. */
export function DeckDetails({
  card,
  shown,
  ...props
}: { card: DeckCard; shown: MediaPicture } & Omit<
  ComponentProps<typeof ViewerDetails>,
  "heading" | "children"
>) {
  const { profiles } = useProfiles();
  return (
    <ViewerDetails heading={resultHeading(shown, profiles)} {...props}>
      <Stack gap="lg">
        {card.card && <DreamWhy card={card.card} media={shown.media.id} />}
        <MediaDetails item={shown.media} />
      </Stack>
    </ViewerDetails>
  );
}

/**
 * The image a single card's image was made from, which the card can show in its place as Original
 * beside Current.
 */
export function useOriginal(card: DeckCard | undefined) {
  const [upscaleShown] = useUpscaleShown();
  const [shownFor, setShownFor] = useState<string>();
  const media = card && !isMulti(card) ? card.members[0]!.media : undefined;
  const parentId = media?.kind === "image" ? media.parentId : undefined;
  const original = useQuery({ ...queries.item(parentId ?? 0), enabled: parentId !== undefined });
  if (!card || !parentId || original.data?.kind !== "image" || original.data.deletedAt) return;
  return {
    picture: mediaPicture(original.data, upscaleShown),
    shown: shownFor === card.key,
    show: (shown: boolean) => setShownFor(shown ? card.key : undefined),
  };
}
export type Original = ReturnType<typeof useOriginal>;
