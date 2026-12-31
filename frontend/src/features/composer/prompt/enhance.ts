// Prompt enhancement: the Improve Prompt level Studio rewrites a prompt with before it runs, and
// the add-ons on top of it.
import { DEFAULT_ADD_ONS, DEFAULT_ENHANCE, type LibraryTemplate } from "../../../api/types.gen";
import { firstLine, recordLine } from "../../../app/library/record-line";
import { sortedBy } from "../../../lib/lists/sort";
import { usePreferences } from "../../../queries/account/settings";
import { useTemplates } from "../../../queries/library/library";
import { askAssistant, useAssistantModel } from "../../../queries/models/assistant";
import { composer, draft, updateDraft } from "../draft/draft";
import { finished } from "../draft/prompt-steps";
import { previewed, propose, setBusy, stoppable } from "./proposal";

export const OFF = "off";
export const GUIDES = "guides";
export const NEGATIVE = "negative";
/** Studio's own levels, lightest first; any other Improve Prompt template also works as one, under Custom. */
const LEVELS = ["improve:tidy", "improve:enhance", "improve:creative"];
/** The add-ons that aren't Library templates. */
const BUILT_IN_ADD_ONS = [
  { id: GUIDES, name: "Follow Guides", hint: "Follows the model's guide." },
  { id: NEGATIVE, name: "Negative Prompt", hint: "Writes what to keep out." },
];

const line = (s: LibraryTemplate) => ({
  id: s.id,
  name: s.name,
  hint: recordLine(s.description, firstLine(s.instruction)),
});

/** The account's default level and add-ons, every choice of each, and the draft's. */
export function useEnhance() {
  const preferences = usePreferences(),
    styles = useTemplates("improve");
  const known = (id: string) => !styles.data || styles.data.some((s) => s.id === id);
  // A style that has gone counts as Off, or as an add-on left out.
  const level = (id: string) => (id === OFF || known(id) ? id : OFF);
  const kept = (ids: string[]) =>
    ids.filter((id) => id === GUIDES || id === NEGATIVE || known(id)).sort();
  const standard = () => level(DEFAULT_ENHANCE);
  /** Off sends the prompt as typed unless they chose add-ons. */
  const addOnsStandard = (at: string) => (at === OFF ? [GUIDES] : kept(DEFAULT_ADD_ONS.split(",")));
  const fallback = () => level(preferences.data?.enhance || DEFAULT_ENHANCE);
  const addOnsAt = (at: string) => kept(preferences.data?.enhanceAddOns ?? addOnsStandard(at));
  const addOnsFallback = () => addOnsAt(fallback());
  const chosen = () => draft().enhance ?? fallback();
  const addOnsOn = () => draft().enhanceAddOns ?? addOnsAt(chosen());
  const custom = () => sortedBy(styles.data, (s) => s.name);
  return {
    /** Studio's own level and add-ons, for Use Default. */
    standard,
    addOnsStandard: () => addOnsStandard(fallback()),
    fallback,
    addOnsFallback,
    levels: () => [
      { id: OFF, name: "Off", hint: "Sends as typed.", section: undefined },
      ...LEVELS.flatMap((id) => (styles.data ?? []).filter((s) => s.id === id)).map((s) => ({
        ...line(s),
        section: undefined,
      })),
      ...custom()
        .filter((s) => !s.modifier && !LEVELS.includes(s.id))
        .map((s, i) => ({ ...line(s), section: i ? undefined : "Custom" })),
    ],
    addOns: () =>
      sortedBy(
        [
          ...BUILT_IN_ADD_ONS,
          ...custom()
            .filter((s) => s.modifier)
            .map(line),
        ],
        (a) => a.name,
      ),
    level: chosen,
    addOnsOn,
    /** Ticks or unticks an add-on for the draft. */
    toggle: (id: string) => {
      const on = addOnsOn();
      updateDraft({
        enhanceAddOns: on.includes(id) ? on.filter((a) => a !== id) : [...on, id],
      });
    },
  };
}

/** Whether the add-ons write anything, as the level does unless it's Off; Follow Guides only steers. */
const writes = (level: string, addOns: string[]) =>
  level !== OFF || addOns.some((a) => a !== GUIDES);

/**
 * With Check Prompt First on, Generate first puts the enhanced prompt, and any negative prompt Enhance
 * wrote, in their fields, with Undo; the next Generate sends them as shown. `due` says whether it
 * would, and `write` is true when it wrote one, so nothing should run yet. A motion prompt an
 * assistant already wrote isn't enhanced again.
 */
export function useEnhanceReview(
  model: () => { id: string; negative: boolean; pictures: number[] } | undefined,
) {
  const enhance = useEnhance(),
    writer = useAssistantModel();
  // A typed negative is sent as typed; Negative Prompt writes one only where none was.
  const addOnsSent = () =>
    enhance
      .addOnsOn()
      .filter((a) => a !== NEGATIVE || (model()?.negative && !draft().negative.trim()));
  const due = () => {
    // Audio's words are spoken as typed, as the queue leaves them too.
    if (composer.kind === "audio") return false;
    if (composer.kind === "video" && finished(draft())) return false;
    if (!draft().prompt.trim() || previewed() || !writer()) return false;
    return writes(enhance.level(), addOnsSent());
  };
  const write = async () => {
    if (!due()) return false;
    const { kind } = composer;
    setBusy("Enhancing Prompt…");
    try {
      const out = await stoppable((signal) =>
        askAssistant(
          {
            action: "rewrite",
            model: writer()!,
            generationModel: model()?.id,
            prompt: draft().prompt.trim(),
            templateId: enhance.level(),
            addOns: addOnsSent(),
            loras: draft()
              .loras.filter((l) => l.enabled)
              .map((l) => l.name),
            referenceIds: model()?.pictures,
          },
          signal,
        ),
      );
      if (!out?.text) return !out;
      propose(out.text.trim(), {
        kind,
        enhanced: true,
        negative: out.negative?.trim(),
        made: { step: "enhanced", model: out.writer, detail: out.guide },
      });
      return true;
    } finally {
      setBusy("");
    }
  };
  return { due, write };
}
