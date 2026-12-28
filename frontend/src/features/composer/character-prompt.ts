// A character in a draft: the pictures that join its references and the appearance in its prompt.
import type { StoreCharacter } from "../../api/types.gen";

const present = (...ids: (number | undefined)[]) => ids.filter((id): id is number => !!id);

/** Every picture of a character, the ones that hold a person best first. */
export const picturesOf = (c: StoreCharacter) =>
  present(c.face, c.body, c.turnaround, c.angle, c.expressions, c.scene);

/** The two pictures picking a character attaches, as Studio's `Character.References` does. */
export const referencesOf = (c: StoreCharacter) =>
  present(c.face, c.turnaround, c.body, c.angle).slice(0, 2);

/** An H3 prompt up to where its description's own words start. */
const H3 = /^integrated_multimodal_description:(?:\s*\[Shot 1\])?/m;
/** The appearance as the sentence that opens an H3 description. */
const sentence = (c: StoreCharacter) =>
  ` ${c.appearance.trim().replace(/\s+/g, " ")}`.replace(/[^.!?]$/, "$&.");
/** The appearance as a block of its own, wherever it sits. */
const block = (c: StoreCharacter) =>
  new RegExp(
    `(?:^|\\n{2,})${c.appearance.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\n{2,}|$)`,
  );
const inH3 = (c: StoreCharacter, prompt: string) => H3.test(prompt) && prompt.includes(sentence(c));

/** Whether the character's appearance is in the prompt. */
export const hasAppearance = (c: StoreCharacter, prompt: string) =>
  !!c.appearance.trim() && (inH3(c, prompt) || block(c).test(prompt.trim()));

/**
 * The prompt starting with the character's appearance, once, as Studio's `Character.Prompt` does. An
 * H3 prompt takes it into its description, as its sections stay first.
 */
export function withCharacter(c: StoreCharacter, prompt: string) {
  const appearance = c.appearance.trim();
  if (!appearance || hasAppearance(c, prompt)) return prompt;
  return H3.test(prompt)
    ? prompt.replace(H3, (opening) => opening + sentence(c))
    : `${appearance}\n\n${prompt}`.trim();
}

/** The prompt without the character's appearance, wherever it sits. */
export function withoutCharacter(c: StoreCharacter, prompt: string) {
  if (!c.appearance.trim()) return prompt;
  return inH3(c, prompt)
    ? prompt.replace(sentence(c), "")
    : prompt.trim().replace(block(c), "").replace(/^\n+/, "");
}

/** A character picked for a draft: the words and pictures it added, so taking it out leaves the rest. */
export type DraftCharacter = {
  id: number;
  appearance: string;
  pictures: number[];
  /** An item the draft came from shows them, whatever its words and pictures say of them. */
  shown?: boolean;
};
/** The characters an item shows, for the draft made from it to keep. */
export const shownIn = (ids: number[] | null | undefined): DraftCharacter[] =>
  (ids ?? []).map((id) => ({ id, appearance: "", pictures: [], shown: true }));
/** The characters picked, without those an item the draft no longer follows brought. */
export const pickedOf = (characters: DraftCharacter[]) => characters.filter((c) => !c.shown);

type Holder = { prompt: string; characters: DraftCharacter[]; pictures: number[] };

/**
 * The draft with the character's appearance and pictures, each character's best picture before any
 * second one, so a model that takes few still sees everyone.
 */
export function joined(d: Holder, c: StoreCharacter): Holder {
  const others = d.characters.filter((o) => o.id !== c.id),
    was = d.characters.find((o) => o.id === c.id)?.pictures.filter((id) => d.pictures.includes(id));
  const [best, ...rest] = referencesOf(c).filter((id) => !d.pictures.includes(id));
  const second = new Set(others.flatMap((o) => o.pictures.slice(1)));
  return {
    prompt: withCharacter(c, d.prompt),
    characters: [
      ...others,
      {
        id: c.id,
        appearance: c.appearance,
        pictures: [...(was ?? []), ...present(best, ...rest)],
      },
    ],
    pictures: [
      ...d.pictures.filter((id) => !second.has(id)),
      ...present(best),
      ...d.pictures.filter((id) => second.has(id)),
      ...rest,
    ],
  };
}

/** The draft without what the character added; one a recreated item brought takes its own pictures. */
export function parted(d: Holder, c: StoreCharacter): Holder {
  const was = pickedOf(d.characters).find((o) => o.id === c.id);
  const own = was?.pictures ?? picturesOf(c);
  return {
    prompt: withoutCharacter({ ...c, appearance: was?.appearance ?? c.appearance }, d.prompt),
    characters: d.characters.filter((o) => o.id !== c.id),
    pictures: d.pictures.filter((id) => !own.includes(id)),
  };
}

/**
 * Whether the draft sends the character: its appearance, or, for one picked, a phrase of it left
 * after an edit or a picture among those `sent`. One the item it came from shows stays until taken out.
 */
export function holds(d: Holder, c: StoreCharacter, sent: number[]) {
  if (hasAppearance(c, d.prompt)) return true;
  const was = d.characters.find((o) => o.id === c.id);
  return (
    !!was &&
    (!!was.shown ||
      was.pictures.some((id) => sent.includes(id)) ||
      was.appearance.split(/[,.;\n]+/).some((p) => !!p.trim() && d.prompt.includes(p.trim())))
  );
}
