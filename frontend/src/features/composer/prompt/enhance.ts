// The draft's Enhance (`app/enhance`): its own level and add-ons, else the account's, and the rewrite
// Check Prompt First shows before a run.
import { GUIDES, NEGATIVE, OFF, useEnhanceChoices } from "../../../app/enhance/enhance";
import { askAssistant, useAssistantModel } from "../../../queries/models/assistant";
import { composer, draft } from "../draft/draft";
import { finished } from "../draft/prompt-steps";
import { previewed, propose, setBusy, stoppable } from "./proposal";

/** The account's default level and add-ons, every choice of each, and the draft's. */
export function useEnhance() {
  const choices = useEnhanceChoices();
  const chosen = () => draft().enhance ?? choices.fallback();
  return {
    ...choices,
    level: chosen,
    addOnsOn: () => draft().enhanceAddOns ?? choices.addOnsAt(chosen()),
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
