import type { StoreMedia } from "studio-web/types";

import { type MediaPicture, mediaPicture, mediaTitle } from "../gallery/ViewerPicture";
import { type DreamCard, cardTitle, inputsOf, mediaOf, memberName } from "./cards";

/**
 * A card on the deck: one Dream result, a comparison (pair) whose sides differ in what their
 * labels name, a set, or a gallery item under Review (library).
 */
export type DeckCard = {
  key: string;
  kind: "dream" | "library" | "pair" | "set";
  /** The Dream card behind it; a gallery item under Review has none. */
  card?: DreamCard;
  members: MediaPicture[];
  title: string;
  question?: string;
  labels?: string[];
};

/** A ready Dream card once every result it holds has loaded. */
export function dreamDeckCard(
  card: DreamCard,
  items: Map<number, StoreMedia>,
  upscaleShown: boolean,
): DeckCard | undefined {
  const media = mediaOf(card).map((id) => items.get(id));
  if (!media.length || media.some((item) => !item)) return undefined;
  const members = (media as StoreMedia[]).map((item) => mediaPicture(item, upscaleShown));
  const kind = card.format === "pair" ? "pair" : members.length > 1 ? "set" : "dream";
  const labels = inputsOf(card).sides?.map((side) => side.label);
  return {
    key: `card:${card.id}`,
    kind,
    card,
    members,
    title: cardTitle(card),
    ...(kind === "pair" && { question: card.question || "Which is better?" }),
    ...(kind === "pair" && labels?.length === members.length && { labels }),
  };
}

export const libraryDeckCard = (item: StoreMedia, upscaleShown: boolean): DeckCard => ({
  key: `media:${item.id}`,
  kind: "library",
  members: [mediaPicture(item, upscaleShown)],
  title: mediaTitle(item),
});

/** A member's name: a comparison side's letter with the variant it tries, a set member's number. */
export const sideLabel = (card: DeckCard, index: number) =>
  `${memberName(card.kind === "pair" ? "pair" : "set", index)}${card.labels ? ` · ${card.labels[index]}` : ""}`;

/**
 * What to load ahead of the deck, the next card first: the pictures of the cards under the top one
 * (a video's still, every side of a comparison or set), the top set's other members, and the next
 * two videos.
 */
export function deckPrefetch([top, ...next]: DeckCard[]) {
  const picture = (item: MediaPicture) => (item.type === "video" ? item.thumbnailUrl : item.url);
  const [following = [], ...rest] = next.map((card) => card.members);
  const members =
    top?.kind === "set" ? top.members.slice(1).filter((item) => item.type === "image") : [];
  const ahead = following.concat(members, ...rest);
  return {
    images: [...new Set(ahead.map(picture).filter((url) => url !== undefined))],
    videos: next
      .flatMap((card) => card.members)
      .filter((item) => item.type === "video" && item.url)
      .slice(0, 2)
      .map((item) => item.url!),
  };
}
