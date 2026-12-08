// Dream's views list results, one per card member, newest first: Past and a project's results.
import type { DreamPastResult } from "studio-web/types";

import type { Picture } from "../gallery/ViewerPicture";
import { mediaDisplay, mediaFile, mediaThumb } from "../generation/composer/referenceMedia";
import { type DreamCard, type DreamKind, cardTitle, choiceOf, mediaOf } from "./cards";

/** One result in a view: its media, its verdict and the card it came from. */
export type Result = {
  key: string;
  media: number;
  kind: DreamKind;
  title: string;
  /** When it was made or decided, in milliseconds. */
  at: number;
  card?: DreamCard;
  /** keep, like, pass, or failed for a card that failed. */
  choice?: string;
  /** Dream's own score for it against its project's brief, out of 10. */
  review?: number;
};

/** A result as the viewer shows it; no fetch is needed for its files. */
export const resultPicture = (result: Result): Picture & { result: Result } => ({
  id: String(result.media),
  type: result.kind,
  url: mediaFile(result.media),
  displayUrl: result.kind === "image" ? mediaDisplay(result.media) : undefined,
  thumbnailUrl: mediaThumb(result.media),
  prompt: result.card?.prompt ?? result.title,
  result,
});

/** A card's results. */
export function resultsOf(cards: DreamCard[]): Result[] {
  return cards.flatMap((card) =>
    mediaOf(card).map((media) => {
      const member = choiceOf(card, media);
      return {
        key: `${card.id}:${media}`,
        media,
        kind: card.kind === "video" ? "video" : "image",
        title: cardTitle(card),
        at: card.createdAt,
        card,
        choice: member?.choice || (card.status === "failed" ? "failed" : undefined),
        review: member?.reviewScore ?? card.reviewScore,
      };
    }),
  );
}

const firstPhrase = (text: string) => text.split(/[.,\n]/, 1)[0]?.trim() || "Dream";

/** A Past result, titled by its prompt's first phrase and dated when it was decided. */
export const pastResult = (result: DreamPastResult): Result => ({
  key: result.key,
  media: result.mediaId,
  kind: result.kind === "video" ? "video" : "image",
  title: firstPhrase(result.prompt),
  at: result.decidedAt,
  choice: result.choice,
});
