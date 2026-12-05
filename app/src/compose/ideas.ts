// Characters, ideas and inspiration for the prompt. Characters are the account's Library people:
// choosing one, or completing an @ while typing, writes @Name into the prompt, which Studio turns
// into the person's description and references when the run starts. Ideas (the
// assistant's "ideas" action) and Inspiration (Taste's proposals from the account's ratings) come
// back as a few prompts, which the Ideas chip offers until one is chosen or they are dismissed.
import { useMutation } from "@tanstack/react-query";
import { api } from "studio-web";

import { useAccess } from "@/data/compose";
import { useAllEntries } from "@/data/library";
import { useModelLoading } from "@/data/modelLoading";
import { type Profile, useChatModel } from "@/data/models";
import { type Compose, setPrompt } from "@/state/compose";
import { createStore } from "@/state/store";
import { notify } from "@/ui/feedback";
import type { Action } from "@/ui/types";

export type Person = { description: string; id: string; name: string; referenceIds: number[] };

const suggestions = createStore<string[]>([]);
export const useSuggestions = suggestions.useValue;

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
  return useAllEntries("people", characters).map((entry) => {
    const data = (entry.data ?? {}) as { referenceIds?: number[] };
    return {
      description: entry.description,
      id: entry.id,
      name: entry.name,
      referenceIds: data.referenceIds ?? [],
    };
  });
}

const mention = (person: Person) => `@${person.name}`;
const mentioned = (prompt: string, person: Person) =>
  prompt.toLowerCase().includes(mention(person).toLowerCase());

export const characterActions = (state: Compose, people: Person[]): Action[] =>
  people.map((person) => ({
    detail: person.description || undefined,
    icon: "person",
    key: person.id,
    onPress: () => {
      const prompt = state.prompt.trim();
      if (!mentioned(prompt, person))
        setPrompt(prompt ? `${prompt} ${mention(person)}` : mention(person));
    },
    selected: mentioned(state.prompt, person),
    title: person.name,
  }));

/** While the prompt ends in "@" and the start of a name, the people it could mean. */
export function mentionSuggestions(prompt: string, people: Person[]): Action[] {
  const typed = /(?:^|\s)@([\p{L}\p{N}_ ]{0,40})$/u.exec(prompt);
  if (!typed) return [];
  const start = typed[1]!.toLowerCase();
  return people
    .filter(
      (person) =>
        person.name.toLowerCase().startsWith(start) && person.name.toLowerCase() !== start,
    )
    .slice(0, 6)
    .map((person) => ({
      key: `mention-${person.id}`,
      onPress: () =>
        setPrompt(`${prompt.slice(0, prompt.length - typed[1]!.length - 1)}${mention(person)} `),
      title: mention(person),
    }));
}

/** The wand's Ideas and Inspire Me, which fill the Ideas chip. */
export function useIdeaTools(
  state: Compose,
  profile: Profile | undefined,
): { status?: string; tools: Action[] } {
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
  const status = useModelLoading(ideas, inspire);
  if (!chat || !profile) return { tools: [] };
  const tools: Action[] = [
    ...(access.assistant
      ? [
          {
            icon: "ai" as const,
            disabled: ideas.isPending,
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
            disabled: inspire.isPending,
            key: "inspire",
            onPress: () => inspire.mutate(),
            title: "Inspire Me",
          },
        ]
      : []),
  ];
  return { ...(status ? { status } : {}), tools };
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
