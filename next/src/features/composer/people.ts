// Saved people a prompt names with @Name. Studio expands each mention as the run starts: an editing
// model keeps the person's face from their references, any other reads their description.
import { createMemo } from "solid-js";

import { useLibraryItems } from "../../queries/library";

export type Person = { name: string; description: string; image?: number };

export function usePeople() {
  const people = useLibraryItems(() => "people");
  return createMemo<Person[]>(() =>
    (people.data ?? []).map((p) => ({
      name: p.name,
      description: p.description,
      image: (p.data as { referenceIds?: number[] } | null)?.referenceIds?.[0],
    })),
  );
}

/** The people with pictures whom the prompt names, by their @Name. */
export const named = (prompt: string, people: Person[]) => {
  const text = prompt.toLowerCase();
  return people
    .filter((p) => p.image !== undefined && text.includes(`@${p.name.toLowerCase()}`))
    .map((p) => p.name);
};

/** "Sora's face" or "Sora's and Momo's faces". */
export const faces = (names: string[]) =>
  `${names.map((n) => `${n}'s`).join(names.length > 2 ? ", " : " and ")} face${names.length > 1 ? "s" : ""}`;
