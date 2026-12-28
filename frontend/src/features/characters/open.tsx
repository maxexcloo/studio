import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreCharacter } from "../../api/types.gen";

const Wizard = lazy(() => import("./wizard"));

export type From = {
  character?: StoreCharacter;
  source?: number;
  /** A picture to add to `character`, which opens on Pictures with it in the first empty place. */
  picture?: number;
  /** The Dream card that suggested `character`, who isn't saved yet. */
  card?: number;
  onSaved?: (c: StoreCharacter) => void;
};

const [asked, setAsked] = createSignal<From>();
/**
 * Opens the character wizard: a saved `character` to change, or a new one, from `source` or what a
 * Dream card suggests when given. One left unfinished opens as it was.
 */
export const openCharacter = (from: From = {}) => setAsked({ ...from });

/** Mounted once by the shell, so it outlives the menu or picker that opened it. */
export const CharacterWizard = () => (
  <Loading fallback={null}>
    <Show when={asked()}>{(from) => <Wizard from={from()} />}</Show>
  </Loading>
);
