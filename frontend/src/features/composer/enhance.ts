// Prompt enhancement: the Improve Prompt template Studio rewrites a prompt with before it runs.
import { askAssistant, useAssistantModel, useTemplates } from "../../queries/composer";
import { usePreferences } from "../../queries/settings";
import { draft } from "./draft";
import { previewed, propose, setBusy, stoppable } from "./proposal";

export const OFF = "off";
/** The levels, lightest first; any other Improve Prompt template also works as one. */
export const LEVELS = [
  { id: OFF, name: "Off", hint: "Send as typed" },
  { id: "improve:tidy", name: "Tidy", hint: "Fix the wording, add nothing" },
  { id: "improve:enhance", name: "Enhance", hint: "Expand what's there" },
  { id: "improve:creative", name: "Creative", hint: "Add details freely" },
];

/** The account's default level, its other Improve Prompt templates and the draft's level. */
export function useEnhance() {
  const preferences = usePreferences(),
    styles = useTemplates("improve");
  const fallback = () => preferences.data?.enhance || OFF;
  return {
    fallback,
    others: () => (styles.data ?? []).filter((s) => !LEVELS.some((l) => l.id === s.id)),
    level: () => draft().enhance ?? fallback(),
  };
}

/**
 * With Review Prompt on, Generate first puts the enhanced prompt in the field, with Undo; the next
 * Generate sends it as shown. True when it wrote one, so nothing should run yet.
 */
export function useEnhanceReview(generationModel: () => string | undefined) {
  const enhance = useEnhance(),
    writer = useAssistantModel();
  return async () => {
    const prompt = draft().prompt.trim();
    if (enhance.level() === OFF || !prompt || previewed() || !writer()) return false;
    setBusy("Enhancing Prompt…");
    try {
      const out = await stoppable((signal) =>
        askAssistant(
          {
            action: "rewrite",
            model: writer()!,
            generationModel: generationModel(),
            prompt,
            templateId: enhance.level(),
            loras: draft()
              .loras.filter((l) => l.enabled)
              .map((l) => l.name),
            referenceIds: draft().references,
          },
          signal,
        ),
      );
      if (!out?.text) return !out;
      propose(out.text.trim(), undefined, true);
      return true;
    } finally {
      setBusy("");
    }
  };
}
