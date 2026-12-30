// The composer's audio inputs, each shown only where the model's card offers it.
import { useQuery } from "@tanstack/solid-query";
import { createSignal, For, Show } from "solid-js";

import { queries } from "../../../data/cache/queries";
import { collate } from "../../../lib/lists/sort";
import { ready } from "../../../queries/client/client";
import { gated } from "../../../queries/client/gate";
import { TextArea, TextField } from "../../../ui/fields/text-field";
import { CHOICES, Choice, PickerChip } from "../../../ui/pickers/picker-chip";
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

/** Voice: the library's voices and the model's own its card lists, and any name where it takes one. */
export function VoiceChip() {
  const { current, settled } = useCurrent();
  const caps = () => current()?.caps;
  const library = useQuery(() => {
    const model = settled() ? current() : undefined;
    return gated(queries.voices(model?.id ?? ""), !!model?.caps.voiceLibrary, { voices: [] });
  });
  // A name typed that a voice also has stays in its field.
  const [typed, setTyped] = createSignal("");
  // A library voice shadows a built-in one of the same name, so each name shows once.
  const voices = () =>
    [...new Set([...(ready(library)?.voices ?? []), ...(caps()?.builtInVoices ?? [])])].toSorted(
      collate,
    );
  return (
    <Show
      when={
        (caps()?.voice || caps()?.voiceLibrary) &&
        (library.isPending || voices().length > 0 || caps()?.voiceFree)
      }
    >
      <PickerChip
        label="Voice"
        text={draft().voice ? `Voice · ${draft().voice}` : "Default Voice"}
        narrow
      >
        {(close) => (
          <div class={CHOICES}>
            <Choice
              on={!draft().voice}
              onClick={() => {
                updateDraft({ voice: "" });
                close();
              }}
            >
              Default Voice
            </Choice>
            <For each={voices()}>
              {(v) => (
                <Choice
                  on={draft().voice === v}
                  onClick={() => {
                    updateDraft({ voice: v });
                    close();
                  }}
                >
                  {v}
                </Choice>
              )}
            </For>
            <Show when={caps()?.voiceFree}>
              <div class="mt-1 border-t border-separator px-3 pt-3 in-data-popover:pb-3">
                <TextField
                  label="Voice Name"
                  hideLabel
                  value={
                    draft().voice === typed() || !voices().includes(draft().voice ?? "")
                      ? (draft().voice ?? "")
                      : ""
                  }
                  onChange={(voice) => {
                    setTyped(voice);
                    updateDraft({ voice });
                  }}
                  placeholder="Voice Name"
                />
              </div>
            </Show>
          </div>
        )}
      </PickerChip>
    </Show>
  );
}
