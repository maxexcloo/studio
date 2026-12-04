import { useQuery } from "@tanstack/react-query";

import { characterMentions, characterProfiles, keepsIdentity } from "../../../../shared/characters";
import type { ComposerInput } from "../../../../shared/generation-input";
import type { Profile } from "../../../../shared/profiles";
import type { MentionOption } from "../../ui/MentionList";
import { useGroupFeature } from "../auth/AccountGate";
import { defaultProfile, useDraftText, useGeneration } from "../generation/GenerationProvider";
import { profileName } from "../generation/payload";
import { charactersQuery } from "./queries";

/** The account's people, while it has People. */
function usePeople() {
  const allowed = useGroupFeature("characters");
  return useQuery({ ...charactersQuery, enabled: allowed }).data ?? [];
}

/** The people a prompt box offers after `@`. */
export function usePeopleMentions(): MentionOption[] {
  return usePeople().map((person) => ({
    name: person.name,
    description: person.description,
    image: person.references[0]?.thumbnailUrl || person.references[0]?.url,
  }));
}

/** "Sora's" or "Sora's and Momo's". */
const possessive = (names: string[]) =>
  names.map((name) => `${name}'s`).join(names.length > 2 ? ", " : " and ");

/**
 * The model an image draft runs on instead of its own while its prompt names people its own
 * can't keep (shared/characters.ts keepsIdentity): the account's best face-keeping model, its
 * default first. The draft keeps its own model, which returns once the prompt names no one.
 */
export function usePersonProfile() {
  const { profiles, models } = useGeneration();
  const people = usePeople();
  return (input: ComposerInput, profile?: Profile) => {
    if (input.kind !== "image" || !profile || keepsIdentity(profile)) return undefined;
    const named = characterMentions(input.prompt, people).map(({ character }) => character.name);
    if (!named.length) return undefined;
    const ready = profiles.filter((each) => each.kind === "image" && each.ready !== false);
    const [keeper] = characterProfiles(ready, [defaultProfile(models.data, "image")?.id]);
    if (!keeper) return undefined;
    const faces = `${possessive(named)} face${named.length > 1 ? "s" : ""}`;
    return {
      profile: keeper,
      note: `keeps ${faces}`,
      why: `${profileName(profile)} can't take people, so Studio uses ${profileName(keeper)} for this run to keep ${faces}.`,
    };
  };
}

/**
 * usePersonProfile for the composer draft as it is typed, rendering the caller only when the
 * people its prompt names change.
 */
export function useDraftPersonProfile(profile?: Profile) {
  const people = usePeople();
  const resolve = usePersonProfile();
  const prompt = useDraftText((draft) =>
    characterMentions(draft.input.prompt, people)
      .map(({ character }) => `@${character.name}`)
      .join(" "),
  );
  const kind = useDraftText((draft) => draft.input.kind);
  return resolve({ kind, prompt } as ComposerInput, profile);
}
