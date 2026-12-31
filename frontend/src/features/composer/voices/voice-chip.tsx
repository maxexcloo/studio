// The Voice chip: who speaks, whether a saved voice the model clones or one of its own by name.
import { useQuery } from "@tanstack/solid-query";
import { AudioLines, Pencil, Trash2 } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreVoice } from "../../../api/types.gen";
import { ReferencePreview } from "../../../app/pages/slots";
import { queries } from "../../../data/cache/queries";
import { collate } from "../../../lib/lists/sort";
import { noop, ready, reportError } from "../../../queries/client/client";
import { gated } from "../../../queries/client/gate";
import { TextField } from "../../../ui/fields/text-field";
import { Icon } from "../../../ui/marks/icon";
import { Menu, MoreButton } from "../../../ui/menus/menu";
import { undoable } from "../../../ui/notices/undo";
import { PickerHeading } from "../../../ui/pickers/grouped-picker";
import { CHOICES, Choice, PickerChip } from "../../../ui/pickers/picker-chip";
import { useCurrent } from "../draft/current";
import { draft, speakAs, updateDraft } from "../draft/draft";
import { useAddStarter, useDeleteVoice, useSavedVoices, useSaveVoice } from "./queries";
import { openVoice } from "./voice";

/**
 * Voice: on a model that clones, the voices saved and Studio's own starters; then the library's voices
 * and the model's own its card lists, and any name where it takes one. One picked speaks alone.
 */
export function VoiceChip() {
  const { current, settled } = useCurrent();
  const caps = () => current()?.caps;
  const library = useQuery(() => {
    const model = settled() ? current() : undefined;
    return gated(queries.voices(model?.id ?? ""), !!model?.caps.voiceLibrary, { voices: [] });
  });
  const { voices: saved, starters } = useSavedVoices();
  const add = useAddStarter(),
    forget = useDeleteVoice(),
    save = useSaveVoice();
  const [preview, setPreview] = createSignal<number | null>(null);
  const clones = () => !!caps()?.audioReferences;
  /** The clip whose voice speaks, on a model that clones one. */
  const heard = () => (clones() ? draft().voices[0] : undefined);
  const says = (v: StoreVoice) =>
    heard() === v.media && draft().transcripts[v.media]?.trim() === v.transcript;
  // A name typed that a voice also has stays in its field.
  const [typed, setTyped] = createSignal("");
  // A library voice shadows a built-in one of the same name, so each name shows once.
  const named = () =>
    [...new Set([...(ready(library)?.voices ?? []), ...(caps()?.builtInVoices ?? [])])].toSorted(
      collate,
    );
  /** A model's own voice speaks once no clip does. */
  const speak = (voice: string) => updateDraft({ voice, ...(clones() && { voices: [] }) });
  const speaking = () => (heard() ? undefined : (draft().voice ?? ""));
  const text = () => {
    const clip = heard();
    if (clip)
      return `Voice · ${(saved().find(says) ?? saved().find((v) => v.media === clip))?.name ?? "Cloned"}`;
    return draft().voice ? `Voice · ${draft().voice}` : "Default Voice";
  };
  return (
    <Show
      when={
        clones() ||
        ((caps()?.voice || caps()?.voiceLibrary) &&
          (library.isPending || named().length > 0 || caps()?.voiceFree))
      }
    >
      <PickerChip label="Voice" text={text()} narrow>
        {(close) => (
          <div class={CHOICES}>
            <Choice on={speaking() === ""} onClick={() => (speak(""), close())}>
              Default Voice
            </Choice>
            <Show when={clones() && saved().length}>
              <PickerHeading>Saved Voices</PickerHeading>
              <For each={saved()} keyed={(v) => v.id}>
                {(v) => (
                  <div class="flex items-center">
                    <div class="min-w-0 flex-1">
                      <Choice
                        on={says(v())}
                        description={v().transcript}
                        onClick={() => (speakAs(v()), close())}
                      >
                        {v().name}
                      </Choice>
                    </div>
                    <Menu
                      label={`${v().name} Actions`}
                      trigger={(p) => <MoreButton {...p} for={v().name} />}
                      items={() => [
                        {
                          label: "Preview",
                          icon: <Icon of={AudioLines} />,
                          onSelect: () => setPreview(v().media),
                        },
                        {
                          label: "Edit",
                          icon: <Icon of={Pencil} />,
                          onSelect: () => (openVoice(v()), close()),
                        },
                        {
                          label: "Delete",
                          icon: <Icon of={Trash2} />,
                          danger: true,
                          divider: true,
                          onSelect: () => {
                            const { id, ...before } = v();
                            void forget
                              .mutate(id)
                              .then(
                                () =>
                                  undoable(
                                    "Voice deleted",
                                    () => void save.mutate(before).catch(reportError),
                                  ),
                                noop,
                              );
                          },
                        },
                      ]}
                    />
                  </div>
                )}
              </For>
            </Show>
            <Show when={clones() && starters().length}>
              <PickerHeading>Starter Voices</PickerHeading>
              <For each={starters()} keyed={(name) => name}>
                {(name) => (
                  <Choice
                    disabled={add.isPending}
                    onClick={() => void add.mutate(name()).then((v) => (speakAs(v), close()), noop)}
                  >
                    {name()}
                  </Choice>
                )}
              </For>
            </Show>
            <Show when={named().length}>
              <Show when={clones()}>
                <PickerHeading>Model Voices</PickerHeading>
              </Show>
              <For each={named()}>
                {(v) => (
                  <Choice on={speaking() === v} onClick={() => (speak(v), close())}>
                    {v}
                  </Choice>
                )}
              </For>
            </Show>
            <Show when={caps()?.voiceFree}>
              <div class="mt-1 border-t border-separator px-3 pt-3 in-data-popover:pb-3">
                <TextField
                  label="Voice Name"
                  hideLabel
                  value={
                    speaking() === typed() || !named().includes(speaking() ?? "")
                      ? (speaking() ?? "")
                      : ""
                  }
                  onChange={(voice) => {
                    setTyped(voice);
                    speak(voice);
                  }}
                  placeholder="Voice Name"
                />
              </div>
            </Show>
          </div>
        )}
      </PickerChip>
      <ReferencePreview
        id={preview()}
        onClose={() => setPreview(null)}
        onDeleted={(id) =>
          draft().voices.includes(id) &&
          updateDraft({ voices: draft().voices.filter((v) => v !== id) })
        }
      />
    </Show>
  );
}
