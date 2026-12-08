// Saved people a prompt names with @Name. Studio expands each mention as the run starts: an
// editing model keeps the person's face from their references, any other reads their description.
import { useMemo } from "react";

import type { MentionOption } from "../../../ui/MentionList";
import { dataOf, personImages, useAllEntries } from "../../library/entries";
import { useAccess } from "./access";
import { useDraft } from "./draft";
import type { Profile } from "./models";
import { useComposerProfile } from "./profile";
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

/** "Sora's" or "Sora's and Momo's". */
const possessive = (names: string[]) =>
  names.map((name) => `${name}'s`).join(names.length > 2 ? ", " : " and ");

/**
 * The model an image run moves to while its prompt names people with pictures and its own model
 * can't edit: Studio's default edit model, else a ready one, which keeps their faces. The draft
 * keeps its own model, which returns once the prompt names no one.
 */
export function usePersonModel(): { profile: Profile; note: string; why: string } | undefined {
  const { characters } = useAccess();
  const { items } = useAllEntries("people", characters);
  const { profile, profiles, work } = useComposerProfile();
  const kind = useDraft((draft) => draft.kind);
  // Renders only when the people the prompt names change.
  const named = useDraft((draft) => {
    const prompt = draft.prompt.toLowerCase();
    return items
      .filter((person) => personImages(dataOf(person)).length)
      .flatMap((person) => (prompt.includes(`@${person.name.toLowerCase()}`) ? person.name : []))
      .join("\n");
  });
  return useMemo(() => {
    if (kind !== "image" || !profile || profile.references > 0 || !named) return undefined;
    const editing = profiles.filter((each) => each.kind === "image" && each.references > 0);
    const keeper =
      editing.find((each) => each.id === work?.editModel) ??
      editing.find((each) => each.group === "Ready");
    if (!keeper) return undefined;
    const names = named.split("\n");
    const faces = `${possessive(names)} face${names.length > 1 ? "s" : ""}`;
    return {
      note: `keeps ${faces}`,
      profile: keeper,
      why: `${profile.name} can't take people, so Studio uses ${keeper.name} for this run to keep ${faces}.`,
    };
  }, [kind, profile, profiles, work?.editModel, named]);
}
