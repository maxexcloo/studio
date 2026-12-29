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
test("a character attaches the two pictures that hold it best, never its scene", () => {
  expect(referencesOf({ ...mara, face: 1, body: 2, turnaround: 3, scene: 4 })).toEqual([1, 3]);
  expect(referencesOf({ ...mara, face: 1, body: 2, angle: 5, expressions: 6 })).toEqual([1, 2]);
  expect(referencesOf({ ...mara, scene: 4 })).toEqual([]);
});

test("an appearance joins a prompt once, ahead of it, and leaves it as it was", () => {
  const prompt = "walking on a beach",
    whole = withCharacter(mara, prompt);
  expect(whole).toBe(`${mara.appearance}\n\n${prompt}`);
  expect(withCharacter(mara, whole)).toBe(whole);
  expect(hasAppearance(mara, whole)).toBe(true);
  expect(withoutCharacter(mara, whole)).toBe(prompt);
});

test("an appearance Studio wrote in as a sentence is found and taken out", () => {
  const sent = `[Shot 1] ${mara.appearance}. She walks.`;
  expect(withCharacter(mara, sent)).toBe(sent);
  expect(withoutCharacter(mara, sent)).toBe("[Shot 1] She walks.");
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
