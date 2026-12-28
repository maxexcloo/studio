import { expect, test } from "vitest";

import { added, moved, nextUp, type Making, type Role } from "./making";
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

test("A picture joins the first empty place, and moving it puts back what it covered", () => {
  const start = making({ step: "details", pictures: { face: 1, turnaround: 3 }, queue: [] });
  const first = added(start, 9);
  expect(first.step).toBe("pictures");
  expect(first.pictures).toMatchObject({ face: 1, body: 9, turnaround: 3 });
  const over = moved(first, "face");
  expect(over.pictures).toMatchObject({ face: 9, body: 0, turnaround: 3 });
  // Closed and asked for again, it still knows what it covered.
  expect(moved(added(over, 9), "scene").pictures).toMatchObject({ face: 1, scene: 9 });
  // One emptied since takes it back.
  expect(moved({ ...over, pictures: { face: 0 } }, "face").pictures.face).toBe(9);
  expect(start.pictures).toEqual({ face: 1, turnaround: 3 });
});

test("A picture they have stays put, and with every place taken it waits for one", () => {
  expect(added(making({ pictures: { body: 9 } }), 9).pictures).toEqual({ body: 9 });
  const full = { face: 1, body: 2, turnaround: 3, angle: 4, expressions: 5, scene: 6 };
  const waiting = added(making({ pictures: full }), 9);
  expect(waiting.pictures).toEqual(full);
  expect(moved(waiting, "angle").pictures).toEqual({ ...full, angle: 9 });
  expect(moved(moved(waiting, "angle"), "scene").pictures).toEqual({ ...full, scene: 9 });
});
