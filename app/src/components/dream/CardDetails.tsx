// A Dream card's details in a sheet: where its idea came from and what it drew on, Dream's own
// review of it against a project brief, and the card's notes.
import type { DreamCard } from "studio-web";
import type { JSONValue } from "studio-web/types";

import { SOURCES, titleOf } from "@/data/dream";
import { DetailList } from "@/ui/DetailList";
import { Sheet } from "@/ui/Sheet";

const text = (value: JSONValue | undefined) =>
  Array.isArray(value)
    ? value.filter((each) => typeof each === "string").join(", ")
    : typeof value === "string"
      ? value
      : "";

/** The card's details as label and value rows, leaving out what it doesn't have. */
export function detailsOf(card: DreamCard): [string, string][] {
  const inputs =
    card.inputs && typeof card.inputs === "object" && !Array.isArray(card.inputs)
      ? card.inputs
      : {};
  const review =
    card.reviewScore === undefined
      ? ""
      : [`${card.reviewScore}/10`, card.reviewNote].filter(Boolean).join(" · ");
  const rows: [string, string][] = [
    ["Source", SOURCES[card.source] ?? card.source],
    ["Why", card.reason],
    ["Project", text(inputs.project)],
    ["Drawn From", text(inputs.likes)],
    ["Styles", text(inputs.styles)],
    ["Person", text(inputs.person)],
    ["Compares", text(inputs.axis)],
    ["Model", text(inputs.model) || (card.jobs ?? []).map((job) => job.model).join(", ")],
    ["Dream’s Review", review],
    ["Notes", card.notes ?? ""],
    ["Prompt", card.prompt],
  ];
  return rows.filter(([, value]) => value);
}

export function CardDetails({ card, onClose }: { card: DreamCard; onClose: () => void }) {
  return (
    <Sheet onClose={onClose} open title={titleOf(card)}>
      <DetailList rows={detailsOf(card)} />
    </Sheet>
  );
}
