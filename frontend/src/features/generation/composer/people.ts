// Saved people a prompt names with @Name. Studio expands each mention as the run starts: an
// editing model keeps the person's face from their references, any other reads their description.
import { useMemo } from "react";
import { useAccess } from "studio-web";

import type { MentionOption } from "../../../ui/MentionList";
import { dataOf, personImages, useAllEntries } from "../../library/entries";
import { mediaThumb } from "./referenceMedia";

export function usePeopleMentions(): MentionOption[] {
  const { items } = useAllEntries("people", useAccess().characters);
  return useMemo(
    () =>
      items.map((person) => {
        const [first] = personImages(dataOf(person));
        return {
          description: person.description,
          name: person.name,
          ...(first !== undefined && { image: mediaThumb(first) }),
        };
      }),
    [items],
  );
}
