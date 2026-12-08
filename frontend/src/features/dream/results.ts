// Dream's views list results, one per card member, newest first: Discards, History, This Week
// and a project's results.
import type { JSONValue } from "studio-web/types";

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

/** A card's results; `only` keeps the members with that choice, such as Discards' passes. */
export function resultsOf(cards: DreamCard[], only?: string): Result[] {
  return cards.flatMap((card) =>
    mediaOf(card)
      .filter((media) => only === undefined || choiceOf(card, media)?.choice === only)
      .map((media) => {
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

type Fields = Record<string, JSONValue>;
const fieldsOf = (value: JSONValue | undefined): Fields =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
const numberOf = (value: JSONValue | undefined) => (typeof value === "number" ? value : 0);
const textOf = (value: JSONValue | undefined) => (typeof value === "string" ? value : "");
const firstPhrase = (text: string) => text.split(/[.,\n]/, 1)[0]?.trim() || "Dream";

/** A History record: Studio's own decisions name their members; imported ones name one result. */
export function historyResults(source: string, value: JSONValue): Result[] {
  const record = fieldsOf(value);
  const kind = record.kind === "video" ? "video" : "image";
  if (source.startsWith("legacy:")) {
    const data = fieldsOf(record.data);
    const media = numberOf(record.mediaId);
    const at = numberOf(data.decidedAt ?? data.at ?? data.time);
    const choice = textOf(data.verdict) || undefined;
    return media
      ? [{ key: source, media, kind, title: firstPhrase(textOf(data.prompt)), at, choice }]
      : [];
  }
  const members = Array.isArray(record.members) ? record.members.map(fieldsOf) : [];
  return members.map((member) => ({
    key: `${source}:${numberOf(member.mediaId)}`,
    media: numberOf(member.mediaId),
    kind,
    title: firstPhrase(textOf(record.prompt)),
    at: numberOf(record.decidedAt),
    choice: textOf(member.choice) || undefined,
  }));
}
