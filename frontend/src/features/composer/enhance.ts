// Prompt enhancement: the Improve Prompt template Studio rewrites a prompt with before it runs.
import { firstLine, recordLine } from "../../lib/record-line";
import { sortedBy } from "../../lib/sort";
import { askAssistant, useAssistantModel, useTemplates } from "../../queries/composer";
import { usePreferences } from "../../queries/settings";
import { draft } from "./draft";
import { previewed, propose, setBusy, stoppable } from "./proposal";

export const OFF = "off";
/** The levels, lightest first; any other Improve Prompt template also works as one, under Custom. */
const LEVELS = [
  { id: OFF, name: "Off", hint: "Sends as typed." },
  { id: "improve:tidy", name: "Tidy", hint: "Cleans up wording, adds nothing." },
  { id: "improve:enhance", name: "Enhance", hint: "Makes what's there specific." },
  { id: "improve:creative", name: "Creative", hint: "Builds a vivid scene." },
];

/** The account's default level, every level and the draft's level. */
export function useEnhance() {
  const preferences = usePreferences(),
    styles = useTemplates("improve");
  const fallback = () => {
    const saved = preferences.data?.enhance || OFF;
    if (saved === OFF || !styles.data) return saved;
    return styles.data.some((s) => s.id === saved) ? saved : OFF;
  };
  return {
    fallback,
    levels: () => [
      ...LEVELS.map((l) => ({ ...l, section: undefined })),
      ...sortedBy(styles.data, (s) => s.name)
        .filter((s) => !LEVELS.some((l) => l.id === s.id))
        .map((s, i) => ({
          id: s.id,
          name: s.name,
          hint: recordLine(s.description, firstLine(s.instruction)),
          section: i ? undefined : "Custom",
        })),
    ],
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
            referenceIds: [...draft().references, ...draft().pictures].filter(Boolean),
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
