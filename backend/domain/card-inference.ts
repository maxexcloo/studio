import {
  type CardKind,
  cardKinds,
  maxCardDescription,
  maxCardName,
} from "../../shared/characters.ts";
import { mayUseFeature } from "../account-policy.js";
import { accountAccessForId } from "../account-store.js";
import { flagEnabled } from "../deployment-settings.js";
import { multiUserEnabled } from "../multi-user-auth.js";
import type { IdleItem } from "./idle-work.ts";

type CardNoun = (typeof cardKinds)[CardKind]["name"];
export interface CardEvidence {
  name: string;
  description: string;
  evidence: string;
}
export type InferredCards = Partial<Record<CardNoun, CardEvidence>>;
export interface CardSource extends IdleItem {
  jobId?: string;
  index?: number;
  createdAt?: string;
  rating?: string | null;
  dream?: unknown;
  faceRedo?: boolean;
  writing?: { kind?: string };
  resultSet?: { character?: unknown; context?: Partial<Record<CardNoun, unknown>> };
  cardSuggestions?: InferredCards;
}

export const isCardSource = (item: CardSource) =>
  Boolean(item.id && item.jobId && item.url) &&
  item.type === "image" &&
  item.status === "done" &&
  !item.uploaded &&
  item.rating !== "disliked" &&
  !item.dream &&
  !item.faceRedo &&
  item.writing?.kind !== "sheet" &&
  !item.resultSet?.character &&
  !Object.values(cardKinds).some(({ name }) => item.resultSet?.context?.[name]) &&
  (item.index ?? 0) === 0;

/** Only the first caption of a recent generation can propose cards. */
export function mayInferCards(item: CardSource, now: number) {
  if (!isCardSource(item) || item.cardSuggestions) return false;
  const age = now - Date.parse(item.createdAt ?? "");
  if (!(age >= 0 && age <= 24 * 60 * 60_000)) return false;
  if (!flagEnabled("STUDIO_GALLERY_CAPTIONS")) return false;
  if (!multiUserEnabled) return !item.ownerId;
  const owner = item.ownerId && accountAccessForId(item.ownerId);
  return mayUseFeature(owner, "characters") && mayUseFeature(owner, "promptAssistant");
}

const maxEvidence = 180;
const words = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
const genericName =
  /^(a|an|the|and|generic|unknown|unnamed|main|central|person|character|subject|figure|man|woman|child|boy|girl|adult|someone|outfit|clothing|clothes|attire|garments?|costume|casual|formal|everyday|scene|setting|location|background|room|place|interior|exterior|indoors?|outdoors?)$/;
const text = (value: unknown, max: number) => {
  const cleaned = typeof value === "string" ? value.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim() : "";
  return cleaned.length <= max ? cleaned : "";
};

export function inferredCards(reply: unknown): InferredCards | undefined {
  if (!reply || typeof reply !== "object") return;
  const cards: InferredCards = {};
  for (const { name: kind } of Object.values(cardKinds)) {
    const raw = (reply as Record<string, unknown>)[kind];
    if (!raw || typeof raw !== "object") continue;
    const fields = raw as Record<string, unknown>;
    const name = text(fields.name, maxCardName);
    const description = text(fields.description, maxCardDescription);
    const evidence = text(fields.evidence, maxEvidence);
    if (
      !words(name).some((word) => !genericName.test(word)) ||
      words(description).length < 3 ||
      words(evidence).length < 3
    )
      continue;
    cards[kind] = { name, description, evidence };
  }
  if (Object.keys(cards).length) return cards;
}
