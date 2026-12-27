import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreCharacter } from "../../api/types.gen";

const Wizard = lazy(() => import("./wizard"));

export type From = {
  character?: StoreCharacter;
  source?: number;
  /** A description to start from, whose name, appearance and pictures are all made at once. */
  build?: string;
  onSaved?: (c: StoreCharacter) => void;
};

const [asked, setAsked] = createSignal<From>();
/**
 * Opens the character wizard: a saved `character` to change, or a new one, from `source` when
 * given or built whole from a description. One left unfinished opens as it was.
 */
export const openCharacter = (from: From = {}) => setAsked({ ...from });

/** Mounted once by the shell, so it outlives the menu or picker that opened it. */
export const CharacterWizard = () => (
  <Loading fallback={null}>
    <Show when={asked()}>{(from) => <Wizard from={from()} />}</Show>
  </Loading>
);
