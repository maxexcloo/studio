import { lazy, Loading, Show } from "solid-js";

import { asked } from "../../app/openers/characters";

const Wizard = lazy(() => import("./wizard"));

/** Mounted once by the shell, so it outlives the menu or picker that opened it. */
export const CharacterWizard = () => (
  <Loading fallback={null}>
    <Show when={asked()}>{(from) => <Wizard from={from()} />}</Show>
  </Loading>
);
