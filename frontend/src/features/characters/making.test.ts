import { flush } from "solid-js";
import { expect, test } from "vitest";

import { type Role } from "../../app/openers/characters";
import {
  added,
  begin,
  fault,
  making as current,
  moved,
  nextUp,
  type Making,
  without,
} from "./making";

const making = (patch: Partial<Making>): Making => ({
  step: "pictures",
  words: "",
  source: 0,
  name: "",
  appearance: "a cook",
  model: "",
  pictures: {},
  before: {},
  faults: {},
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

test("A picture's fault is noted for its own character alone, and it keeps its place", () => {
  begin({ character: { id: 1, name: "Mara", appearance: "a cook", face: 9 } });
  flush();
  fault("another", 9, "Two heads");
  flush();
  expect(current()!.faults).toEqual({});
  fault(current()!.run, 9, "Two heads");
  flush();
  expect(current()!.faults).toEqual({ 9: "Two heads" });
  expect(current()!.pictures.face).toBe(9);
});

test("A faulty picture is not made again from itself, unless nothing else says who they are", () => {
  const face = making({ pictures: { face: 9 }, faults: { 9: "Two heads" } });
  expect(without(face, "face").pictures.face).toBe(0);
  expect(without({ ...face, faults: {} }, "face")).toEqual({ ...face, faults: {} });
  expect(without({ ...face, appearance: " " }, "face").pictures.face).toBe(9);
  const both = {
    ...face,
    pictures: { face: 9, body: 8 },
    faults: { 8: "No arms", 9: "Two heads" },
  };
  expect(without(both, "face").pictures).toEqual({ face: 0, body: 0 });
  // The rest are still made from it, as the person kept it.
  expect(without(face, "scene").pictures.face).toBe(9);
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
