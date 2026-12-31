import { createSignal } from "solid-js";

import type { StoreCharacter } from "../../api/types.gen";

/** The pictures by role; each `stage` is made from those of the stages before it, and one `byHand` only when asked for by itself, as models seldom get it right. */
export const ROLES = [
  { role: "face", label: "Face", stage: 0, byHand: false },
  { role: "body", label: "Full Body", stage: 1, byHand: false },
  { role: "turnaround", label: "Turnaround", stage: 1, byHand: false },
  { role: "angle", label: "Three-Quarter", stage: 2, byHand: true },
  { role: "expressions", label: "Expressions", stage: 2, byHand: true },
  { role: "scene", label: "Scene", stage: 2, byHand: false },
] as const;
export type Role = (typeof ROLES)[number]["role"];

export type From = {
  character?: StoreCharacter;
  source?: number;
  /** A picture to add to `character`, which opens on Pictures with it in the first empty place. */
  picture?: number;
  /** The Dream card that suggested `character`, who isn't saved yet. */
  card?: number;
  onSaved?: (c: StoreCharacter) => void;
};

export const [asked, setAsked] = createSignal<From>();
/**
 * Opens the character wizard: a saved `character` to change, or a new one, from `source` or what a
 * Dream card suggests when given. One left unfinished opens as it was.
 */
export const openCharacter = (from: From = {}) => setAsked({ ...from });
