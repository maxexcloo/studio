import type { StoreMedia } from "studio-web/types";

import { type MediaPicture, mediaPicture, mediaTitle } from "../gallery/ViewerPicture";
import { type DreamCard, cardTitle, mediaOf } from "./cards";

/**
 * A card on the deck: one Dream result, a set (a series, or Love's takes), or a gallery item under
 * Review (library). Dream's comparisons wait on the Comparisons page instead.
 */
export type DeckCard = {
  key: string;
  kind: "dream" | "library" | "set";
  /** The Dream card behind it; a gallery item under Review has none. */
  card?: DreamCard;
  members: MediaPicture[];
  title: string;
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
  return {
    key: `card:${card.id}`,
    kind: members.length > 1 ? "set" : "dream",
    card,
    members,
    title: cardTitle(card),
  };
}

export const libraryDeckCard = (item: StoreMedia, upscaleShown: boolean): DeckCard => ({
  key: `media:${item.id}`,
  kind: "library",
  members: [mediaPicture(item, upscaleShown)],
  title: mediaTitle(item),
});

/**
 * What to load ahead of the deck, the next card first: the pictures of the cards under the top one
 * (a video's still, every member of a set), the top set's other members, and the next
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
