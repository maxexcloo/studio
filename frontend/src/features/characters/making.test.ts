import { expect, test } from "vitest";

import { nextUp, type Making, type Role } from "./making";
import { randomPerson } from "./traits";

const making = (patch: Partial<Making>): Making => ({
  step: "pictures",
  words: "",
  source: 0,
  name: "",
  appearance: "a cook",
  model: "",
  pictures: {},
  before: {},
  jobs: {},
  queue: ["body", "turnaround", "scene"],
  run: "r",
  ...patch,
});
const running = (...roles: Role[]) => roles.includes.bind(roles);

test("Make All makes the face, then the full-length pictures, then the rest", () => {
  const all: Role[] = ["face", "body", "turnaround", "angle", "expressions", "scene"];
  expect(nextUp(making({ queue: all }), running())).toEqual(["face"]);
  expect(nextUp(making({ jobs: { face: 1 } }), running("face"))).toEqual([]);
  expect(nextUp(making({ pictures: { face: 9 } }), running())).toEqual(["body", "turnaround"]);
  const rest = making({ pictures: { face: 9 }, jobs: { body: 2 }, queue: ["scene"] });
  expect(nextUp(rest, running("body"))).toEqual([]);
  // A failed one that left no picture holds the rest until it runs again; one that left its old
  // picture doesn't.
  expect(nextUp(rest, running())).toEqual([]);
  expect(nextUp({ ...rest, pictures: { face: 9, body: 8 } }, running())).toEqual(["scene"]);
  expect(nextUp(making({ ended: true }), running())).toEqual([]);
});

test("Randomise shares no trait with the person it replaces", () => {
  let last = "";
  for (let i = 0; i < 50; i++) {
    const next = randomPerson(last);
    expect(next).not.toContain("undefined");
    const wearing = (text: string) => text.split(", wearing ")[1];
    if (last) expect(wearing(next)).not.toBe(wearing(last));
    last = next;
  }
});
