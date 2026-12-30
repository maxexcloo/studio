import { ready } from "../../../queries/client/client";
// Who the composer's draft shows, which its Characters chip ticks and its run records.
import { useCharacters } from "../../../queries/media/characters";
import type { MediaModel } from "../../../queries/models/models";
import { sentPictures } from "../../models/profile";
import { holds } from "../draft/character-prompt";
import { composer, draft } from "../draft/draft";
import { pictureField } from "./reference-characters";

/** The IDs of the saved characters the draft shows on `current`. */
export function useDraftCharacters(current: () => MediaModel | undefined) {
  const saved = useCharacters();
  return () => {
    const d = draft(),
      characters = ready(saved);
    // Studio drops any since deleted, so until they load those the draft holds stand.
    if (!characters) return d.characters.map((c) => c.id);
    const sent = sentPictures(d, current()?.caps ?? { kind: composer.kind });
    return characters
      .filter((c) => holds({ ...d, pictures: d[pictureField()] }, c, sent))
      .map((c) => c.id);
  };
}
