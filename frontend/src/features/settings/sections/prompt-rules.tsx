import { Show } from "solid-js";

import { useSaveTaste, useTaste } from "../../../queries/taste";
import { PromptRules } from "../../taste/preferences";

/** Prompt Rules: what everything Studio writes always includes and never uses. */
export default function PromptRulesSection() {
  const taste = useTaste();
  const save = useSaveTaste();
  return (
    <Show when={taste.data}>
      {(value) => (
        <PromptRules prefs={value().preferences} onSave={(patch) => save.mutate(patch)} />
      )}
    </Show>
  );
}
