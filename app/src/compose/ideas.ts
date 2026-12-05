// Characters, ideas and inspiration for the prompt. Characters are the account's Library people:
// choosing one writes their name into the prompt and adds their reference images. Ideas (the
// assistant's "ideas" action) and Inspiration (Taste's proposals from the account's ratings) come
// back as a few prompts, which the Ideas chip offers until one is chosen or they are dismissed.
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { api } from "studio-web";
import { libraryQueries } from "studio-web/library";

import { type Profile, useAccess, useChatModel } from "@/data/compose";
import { addReference, type Compose, setPrompt } from "@/state/compose";
import { createStore } from "@/state/store";
import { notify } from "@/ui/feedback";
import type { Action } from "@/ui/types";

export type Person = { description: string; id: string; name: string; referenceIds: number[] };

const suggestions = createStore<string[]>([]);
export const useSuggestions = suggestions.use;

/** "1. A fox…\n2. …" or paragraphs, as separate prompts without their numbering. */
export function splitIdeas(text: string) {
  const lines = text
    .split(/\n+/)
    .map((line) =>
      line
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
        .replace(/^\*\*(.+?)\*\*:?\s*/, "$1: ")
        .trim(),
    )
    .filter((line) => line.length > 12);
  return lines.length ? lines.slice(0, 5) : [text.trim()].filter(Boolean);
}

/** The account's people, while it has Characters and the Library plugin. */
export function usePeople(): Person[] {
  const { characters } = useAccess();
  const list = useInfiniteQuery({ ...libraryQueries.items("people"), enabled: characters });
  return (list.data?.pages ?? []).flatMap((page) =>
    (page.items ?? []).map((entry) => {
      const data = (entry.data ?? {}) as { referenceIds?: number[] };
      return {
        description: entry.description,
        id: entry.id,
        name: entry.name,
        referenceIds: data.referenceIds ?? [],
      };
    }),
  );
}

/** Writes the name into the prompt and adds the person's references the model has room for. */
function insertPerson(state: Compose, profile: Profile, person: Person) {
  const prompt = state.prompt.trim();
  if (!prompt.includes(person.name)) setPrompt(prompt ? `${prompt} ${person.name}` : person.name);
  for (const id of person.referenceIds) addReference(id, profile.references);
}

export const characterActions = (state: Compose, profile: Profile, people: Person[]): Action[] =>
  people.map((person) => ({
    detail: person.description || undefined,
    icon: "person",
    key: person.id,
    onPress: () => insertPerson(state, profile, person),
    selected: state.prompt.includes(person.name),
    title: person.name,
  }));

/** The wand's Ideas and Inspire Me, which fill the Ideas chip. */
export function useIdeaTools(state: Compose, profile: Profile | undefined): Action[] {
  const access = useAccess();
  const chat = useChatModel();
  const offer = (text: string | undefined) => {
    const ideas = splitIdeas(text ?? "");
    if (ideas.length) suggestions.set(ideas);
    else notify("No ideas came back", "warning");
  };
  const ideas = useMutation({
    mutationFn: () =>
      api.request("POST /api/plugins/chat/assistant", {
        body: {
          action: "ideas",
          generationModel: profile?.id ?? "",
          model: chat ?? "",
          prompt: state.prompt,
        },
      }),
    onSuccess: (draft) => offer(draft.text),
  });
  const inspire = useMutation({
    mutationFn: () =>
      api.request("POST /api/plugins/taste/prompts", {
        body: { model: chat ?? "", prompt: state.prompt },
      }),
    onSuccess: (answer) => offer(answer.text),
  });
  if (!chat || !profile) return [];
  return [
    ...(access.assistant
      ? [
          {
            icon: "ai" as const,
            key: "ideas",
            onPress: () =>
              state.prompt.trim() ? ideas.mutate() : notify("Write a prompt first", "warning"),
            title: "Suggest Ideas",
          },
        ]
      : []),
    ...(access.inspiration
      ? [
          {
            icon: "ai" as const,
            key: "inspire",
            onPress: () => inspire.mutate(),
            title: "Inspire Me",
          },
        ]
      : []),
  ];
}

/** Each suggestion replaces the prompt; Dismiss clears them. */
export const ideaActions = (ideas: string[]): Action[] => [
  ...ideas.map((idea, index) => ({
    key: `idea-${index}`,
    onPress: () => {
      setPrompt(idea);
      suggestions.set([]);
    },
    title: idea,
  })),
  { destructive: true, key: "dismiss", onPress: () => suggestions.set([]), title: "Dismiss Ideas" },
];
