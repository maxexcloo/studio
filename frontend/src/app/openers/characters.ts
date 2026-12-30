import { createSignal } from "solid-js";

import type { StoreCharacter } from "../../api/types.gen";

/** The pictures by role; each `stage` is made from those of the stages before it. */
export const ROLES = [
  { role: "face", label: "Face", stage: 0 },
  { role: "body", label: "Full Body", stage: 1 },
  { role: "turnaround", label: "Turnaround", stage: 1 },
  { role: "angle", label: "Three-Quarter", stage: 2 },
  { role: "expressions", label: "Expressions", stage: 2 },
  { role: "scene", label: "Scene", stage: 2 },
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
