import { createSignal } from "solid-js";
import type { DreamCard } from "studio-web/types";

import { persisted } from "../../lib/persisted";
import type { DreamKind } from "../../queries/dream";

/** The deck's kind and the video mute choice, remembered across visits. */
export const [prefs, savePrefs] = persisted("dream", { kind: "image" as DreamKind, muted: false });

/** Judged cards per kind, newest last, so Undo works through the session even on an empty deck. */
const [judged, setJudged] = createSignal<Record<DreamKind, DreamCard[]>>({ image: [], video: [] });
export const lastJudged = (kind: DreamKind) => judged()[kind].at(-1);
export const pushJudged = (card: DreamCard) =>
  setJudged((j) => ({ ...j, [card.kind]: [...j[card.kind as DreamKind], card] }));
export const popJudged = (kind: DreamKind) =>
  setJudged((j) => ({ ...j, [kind]: j[kind].slice(0, -1) }));

export const [settingsOpen, setSettingsOpen] = createSignal(false);
/** When Dream was last opened before this visit, so projects can show "N New". */
export const [since, setSince] = createSignal<number | null>(null);

export const DREAM_VIEWS = [
  { value: "deck", label: "Dream" },
  { value: "projects", label: "Projects" },
  { value: "suggestions", label: "Suggestions" },
  { value: "past", label: "Past" },
] as const;
export type DreamView = (typeof DREAM_VIEWS)[number]["value"];
