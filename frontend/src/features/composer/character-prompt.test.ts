import { expect, test } from "vitest";

import {
  hasAppearance,
  holds,
  joined,
  parted,
  shownIn,
  referencesOf,
  withCharacter,
  withoutCharacter,
} from "./character-prompt";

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
])("an appearance joins a prompt once and leaves it as it was", (prompt, whole) => {
  expect(withCharacter(mara, prompt)).toBe(whole);
  expect(withCharacter(mara, whole)).toBe(whole);
  expect(hasAppearance(mara, whole)).toBe(true);
  expect(withoutCharacter(mara, whole)).toBe(prompt);
});

const pictured = { ...mara, appearance: "Mara, a tall woman", face: 1, turnaround: 2 };
const noor = { id: 2, name: "Noor", appearance: "Noor, a cook", face: 3, body: 4 };
const typed = { prompt: "on a beach", characters: [], pictures: [9, 2] };

test("everyone's best picture joins a draft before anyone's second", () => {
  const both = joined(joined({ ...typed, pictures: [9] }, pictured), noor);
  expect(both.pictures).toEqual([9, 1, 3, 2, 4]);
});

test("a character taken out leaves what was typed and chosen by hand", () => {
  const both = joined(joined(typed, pictured), noor);
  // Changed in Settings since, she still takes out the words she brought.
  expect(parted(both, { ...pictured, appearance: "Mara, short" })).toMatchObject({
    prompt: "Noor, a cook\n\non a beach",
    pictures: [9, 2, 3, 4],
  });
  expect(parted(parted(both, noor), pictured)).toEqual(typed);
});

test("a draft holds a character until neither their words nor their pictures would be sent", () => {
  const d = joined(typed, noor);
  expect(holds(d, noor, [])).toBe(true);
  expect(holds({ ...d, prompt: "Noor, a baker, on a beach" }, noor, [])).toBe(true);
  expect(holds({ ...d, prompt: "a boat" }, noor, [9, 2, 3])).toBe(true);
  expect(holds({ ...d, prompt: "a boat" }, noor, [])).toBe(false);
  expect(holds(typed, noor, [])).toBe(false);
});

test("someone an item showed stays in the draft made from it until taken out", () => {
  const d = { prompt: "a boat", characters: shownIn([noor.id]), pictures: [9, 3] };
  expect(holds(d, noor, [])).toBe(true);
  expect(parted(d, noor)).toEqual({ prompt: "a boat", characters: [], pictures: [9] });
  expect(joined(d, noor).characters).toMatchObject([{ id: noor.id, appearance: noor.appearance }]);
});
