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
