// The composer's Instructions field, shown only where the model's card offers it.
import { TextArea } from "../../../ui/fields/text-field";
import { useCurrent } from "../draft/current";
import { draft, updateDraft } from "../draft/draft";
import { FieldClear } from "../draft/field-clear";

/** Instructions: how speech is spoken or, for music, its style; required where the card says. */
export function Instructions() {
  const { current } = useCurrent();
  const music = () => current()?.caps.audioKind === "music";
  return (
    <div class="flex animate-view-enter items-start gap-1">
      <TextArea
        hideLabel
        label={music() ? "Style" : "Instructions"}
        value={draft().instructions ?? ""}
        onChange={(instructions) => updateDraft({ instructions })}
        rows={1}
        placeholder={music() ? "Genre, mood, instruments…" : "How it's spoken…"}
        class="max-h-24 min-h-9 bg-default/60! py-[max(0px,calc((--spacing(9)-1lh)/2))] text-base! md:text-sm!"
      />
      <FieldClear
        label={music() ? "Style" : "Instructions"}
        value={draft().instructions ?? ""}
        onChange={(instructions) => updateDraft({ instructions })}
      />
    </div>
  );
}
