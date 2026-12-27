import { Show } from "solid-js";

import type { StoreCharacter } from "../../api/types.gen";
import { useCharacters } from "../../queries/characters";
import { ready } from "../../queries/client";
import { CharactersChip } from "../characters/chip";
import { holds, referencesOf } from "./character-prompt";
import { composer, draft, updateDraft } from "./draft";
import { clipSlots, sentPictures, slots, takesBoth } from "./profile";
import { pickCharacter, pictureField } from "./reference-characters";
import { useCurrent } from "./submit";

/**
 * The draft's characters, on any image model and on video models that take reference pictures: a
 * model that takes no pictures gets their appearance alone.
 */
export function DraftCharactersChip() {
  const { current } = useCurrent();
  const saved = useCharacters();
  const caps = () => current()?.caps ?? { kind: composer.kind };
  const video = () => composer.kind === "video";
  const room = () =>
    video()
      ? clipSlots(caps(), draft().videoMode).pictures.length
      : slots(caps(), draft().videoMode).length;
  const pictures = () => draft()[pictureField()];
  const sent = () => sentPictures(draft(), caps());
  const kept = () =>
    (ready(saved) ?? [])
      .filter((c) => holds({ ...draft(), pictures: pictures() }, c, sent()))
      .map((c) => c.id);
  const pick = (c: StoreCharacter, add: boolean) => {
    // With no frames chosen, a video that takes one or the other takes their pictures.
    if (
      add &&
      takesBoth(caps()) &&
      referencesOf(c).length &&
      !draft().references.some(Boolean) &&
      draft().videoMode === "frames"
    )
      updateDraft({ videoMode: "references" });
    pickCharacter(c, add);
  };
  const togglePicture = (c: StoreCharacter, id: number) =>
    updateDraft(
      pictures().includes(id)
        ? { [pictureField()]: pictures().filter((p) => p !== id) }
        : {
            [pictureField()]: [...pictures(), id],
            characters: draft().characters.map((o) =>
              o.id === c.id ? { ...o, pictures: [...new Set([...o.pictures, id])] } : o,
            ),
          },
    );
  return (
    <Show when={composer.kind === "image" || (video() && caps().videoReferences)}>
      <CharactersChip
        composer
        characters={kept()}
        onCharacters={(_, c, add) => pick(c, add)}
        note={
          !current() || room()
            ? undefined
            : video()
              ? "With frames, this model uses their description, not their pictures."
              : "This model uses their description, not their pictures."
        }
        pictures={
          room()
            ? { refs: sent(), full: pictures().length >= room(), onPick: togglePicture }
            : undefined
        }
      />
    </Show>
  );
}
