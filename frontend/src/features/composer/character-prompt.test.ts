import { expect, test } from "vitest";

import { hasAppearance, referencesOf, withCharacter, withoutCharacter } from "./character-prompt";

const mara = { id: 1, name: "Mara", appearance: "a tall woman with $1 silver hair" };
const FIRST =
  "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.";

test("a character attaches the two pictures that hold it best, never its scene", () => {
  expect(referencesOf({ ...mara, face: 1, body: 2, turnaround: 3, scene: 4 })).toEqual([1, 3]);
  expect(referencesOf({ ...mara, face: 1, body: 2, angle: 5, expressions: 6 })).toEqual([1, 2]);
  expect(referencesOf({ ...mara, scene: 4 })).toEqual([]);
});

test.each([
  ["walking on a beach", `${mara.appearance}\n\nwalking on a beach`],
  [
    `${FIRST}\n\nintegrated_multimodal_description: [Shot 1] Live-action, she walks.\n\noverall_soundscape: Waves.`,
    `${FIRST}\n\nintegrated_multimodal_description: [Shot 1] ${mara.appearance}. Live-action, she walks.\n\noverall_soundscape: Waves.`,
  ],
  [
    "integrated_multimodal_description: She walks.\n\noverall_soundscape: Waves.",
    `integrated_multimodal_description: ${mara.appearance}. She walks.\n\noverall_soundscape: Waves.`,
  ],
])("an appearance joins a prompt once and leaves it as it was", (prompt, joined) => {
  expect(withCharacter(mara, prompt)).toBe(joined);
  expect(withCharacter(mara, joined)).toBe(joined);
  expect(hasAppearance(mara, joined)).toBe(true);
  expect(withoutCharacter(mara, joined)).toBe(prompt);
});
