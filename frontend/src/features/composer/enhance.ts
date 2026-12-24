// Prompt enhancement: the Improve Prompt level Studio rewrites a prompt with before it runs, and
// the add-ons on top of it.
import { firstLine, recordLine } from "../../lib/record-line";
import { sortedBy } from "../../lib/sort";
import { askAssistant, useAssistantModel, useTemplates } from "../../queries/composer";
import { usePreferences } from "../../queries/settings";
import { draft, updateDraft } from "./draft";
import { previewed, propose, setBusy, stoppable } from "./proposal";

export const OFF = "off";
export const GUIDES = "guides";
export const NEGATIVE = "negative";
/** The levels, lightest first; any other Improve Prompt template also works as one, under Custom. */
const LEVELS = [
  { id: OFF, name: "Off", hint: "Sends as typed." },
  { id: "improve:tidy", name: "Tidy", hint: "Cleans up wording, adds nothing." },
  { id: "improve:enhance", name: "Enhance", hint: "Makes what's there specific." },
  { id: "improve:creative", name: "Creative", hint: "Builds a vivid scene." },
];
/** The add-ons that aren't Library templates. */
const BUILT_IN_ADD_ONS = [
  { id: GUIDES, name: "Follow Guides", hint: "Follows the model's prompting guide." },
  { id: NEGATIVE, name: "Negative Prompt", hint: "Writes what to keep out." },
];
/** Unset, the add-ons are Follow Guides alone. */
const DEFAULT_ADD_ONS = [GUIDES];

/** The account's default level and add-ons, every choice of each, and the draft's. */
export function useEnhance() {
  const preferences = usePreferences(),
    styles = useTemplates("improve");
  const known = (id: string) => !styles.data || styles.data.some((s) => s.id === id);
  const fallback = () => {
    const saved = preferences.data?.enhance || OFF;
    return saved === OFF || known(saved) ? saved : OFF;
  };
  const addOnsFallback = () =>
    (preferences.data?.enhanceAddOns ?? DEFAULT_ADD_ONS).filter(
      (id) => id === GUIDES || id === NEGATIVE || known(id),
    );
  const custom = () => sortedBy(styles.data, (s) => s.name);
  return {
    fallback,
    addOnsFallback,
    levels: () => [
      ...LEVELS.map((l) => ({ ...l, section: undefined })),
      ...custom()
        .filter((s) => !s.modifier && !LEVELS.some((l) => l.id === s.id))
        .map((s, i) => ({
          id: s.id,
          name: s.name,
          hint: recordLine(s.description, firstLine(s.instruction)),
          section: i ? undefined : "Custom",
        })),
    ],
    addOns: () =>
      sortedBy(
        [
          ...BUILT_IN_ADD_ONS,
          ...custom()
            .filter((s) => s.modifier)
            .map((s) => ({
              id: s.id,
              name: s.name,
              hint: recordLine(s.description, firstLine(s.instruction)),
            })),
        ],
        (a) => a.name,
      ),
    level: () => draft().enhance ?? fallback(),
    addOnsOn: () => draft().enhanceAddOns ?? addOnsFallback(),
    /** Ticks or unticks an add-on for the draft. */
    toggle: (id: string) => {
      const on = draft().enhanceAddOns ?? addOnsFallback();
      updateDraft({
        enhanceAddOns: on.includes(id) ? on.filter((a) => a !== id) : [...on, id],
      });
    },
  };
}

/** Whether the add-ons write anything, as the level does unless it's Off; Follow Guides only steers. */
export const writes = (level: string, addOns: string[]) =>
  level !== OFF || addOns.some((a) => a !== GUIDES);

/**
 * With Review Prompt on, Generate first puts the enhanced prompt, and any negative prompt Enhance
 * wrote, in their fields, with Undo; the next Generate sends them as shown. True when it wrote
 * one, so nothing should run yet.
 */
export function useEnhanceReview(model: () => { id: string; negative: boolean } | undefined) {
  const enhance = useEnhance(),
    writer = useAssistantModel();
  return async () => {
    const prompt = draft().prompt.trim();
    // A typed negative is sent as typed; Negative Prompt writes one only where none was.
    const addOns = enhance
      .addOnsOn()
      .filter((a) => a !== NEGATIVE || (model()?.negative && !draft().negative.trim()));
    if (!writes(enhance.level(), addOns) || !prompt || previewed() || !writer()) return false;
    setBusy("Enhancing Prompt…");
    try {
      const out = await stoppable((signal) =>
        askAssistant(
          {
            action: "rewrite",
            model: writer()!,
            generationModel: model()?.id,
            prompt,
            templateId: enhance.level(),
            addOns,
            loras: draft()
              .loras.filter((l) => l.enabled)
              .map((l) => l.name),
            referenceIds: [...draft().references, ...draft().pictures].filter(Boolean),
          },
          signal,
        ),
      );
      if (!out?.text) return !out;
      propose(out.text.trim(), undefined, true, out.negative?.trim());
      return true;
    } finally {
      setBusy("");
    }
  };
}
