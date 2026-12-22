// The composer's audio inputs, each shown only where the model's card offers it.
import { useQuery } from "@tanstack/solid-query";
import { For, Show } from "solid-js";

import { queries } from "../../data/core";
import { collate } from "../../lib/sort";
import { gated } from "../../queries/gate";
import { CHOICES, Choice, PickerChip } from "../../ui/picker-chip";
import { TextArea, TextField } from "../../ui/text-field";
import { draft, updateDraft } from "./draft";
import { FieldClear } from "./field-clear";
import { useCurrent } from "./submit";

/** Instructions: how speech is spoken or, for music, its style; required where the card says. */
export function Instructions() {
  const { current } = useCurrent();
  const music = () => current()?.caps.audioKind === "music";
  return (
    <div class="flex items-start gap-1">
      <TextArea
        label={music() ? "Style" : "Instructions"}
        value={draft().instructions ?? ""}
        onChange={(instructions) => updateDraft({ instructions })}
        rows={1}
        placeholder={music() ? "Genre, mood, instruments…" : "How it's spoken…"}
        class="max-h-24 min-h-9 border-0! bg-default/60! text-base! shadow-none! md:text-sm!"
      />
      <FieldClear
        label={music() ? "Style" : "Instructions"}
        value={draft().instructions ?? ""}
        onChange={(instructions) => updateDraft({ instructions })}
      />
    </div>
  );
}

/** Voice: the library's voices where the card lists them, and a name of the model's own where it takes one. */
export function VoiceChip() {
  const { current } = useCurrent();
  const caps = () => current()?.caps;
  const voices = useQuery(() => ({
    ...gated(queries.voices(current()?.id ?? ""), !!caps()?.voiceLibrary, { voices: [] }),
    select: (r: { voices: string[] | null }) => (r.voices ?? []).toSorted(collate),
  }));
  return (
    <Show when={caps()?.voice || caps()?.voiceLibrary}>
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
            <For each={voices.data ?? []}>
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
            <Show when={caps()?.voice}>
              <div class="mt-1 border-t border-separator px-3 pt-3 in-data-popover:pb-3">
                <TextField
                  label="Voice Name"
                  hideLabel
                  value={draft().voice ?? ""}
                  onChange={(voice) => updateDraft({ voice })}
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
