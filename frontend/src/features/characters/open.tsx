import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreCharacter } from "../../api/types.gen";
import type { Step } from "./making";

const Wizard = lazy(() => import("./wizard"));

export type From = {
  character?: StoreCharacter;
  source?: number;
  /** Where a saved character opens, Details unless given. */
  step?: Step;
  onSaved?: (c: StoreCharacter) => void;
};

const [asked, setAsked] = createSignal<From>();
/**
 * Opens the character wizard: a saved `character` to change, or a new one, from `source` when
 * given. One left unfinished opens as it was.
 */
export const openCharacter = (from: From = {}) => setAsked({ ...from });

/** Mounted once by the shell, so it outlives the menu or picker that opened it. */
export const CharacterWizard = () => (
  <Loading fallback={null}>
    <Show when={asked()}>{(from) => <Wizard from={from()} />}</Show>
  </Loading>
);
