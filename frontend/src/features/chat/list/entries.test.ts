import { expect, it } from "vitest";

import type { ChatConversation } from "../../../api/types.gen";
import type { Trail } from "../../iterate/steps";
import { everyId, ofChat, ofTrail, ticked, together } from "./entries";

const chat = (id: string, updatedAt: number, pinned = false) =>
  ofChat({ id, title: id, updatedAt, pinned, model: "", status: "" } as ChatConversation);
const trail = (ref: string, latest: number, pinned = false) =>
  ofTrail({ ref, name: ref, latest, pinned } as Trail);
const ids = (list: { id: string }[]) => list.map((e) => e.id).join(" ");

it("lists chats and sessions together, newest first, the pinned leading", () => {
  const chats = [chat("p1", 2, true), chat("a", 9), chat("b", 5)];
  const trails = [trail("x", 7), trail("p2", 3, true), trail("y", 1)];
  expect(ids(together(chats, trails, "", false))).toBe("p2 p1 a x b y");
});

it("holds back a session older than the chats read while more are to come", () => {
  const trails = [trail("x", 7), trail("y", 1)];
  expect(ids(together([chat("a", 9), chat("b", 5)], trails, "", true))).toBe("a x b");
  expect(ids(together([chat("a", 9), chat("b", 5), chat("c", 0)], trails, "", false))).toBe(
    "a x b y c",
  );
});

it("waits for every pinned chat before the last pinned sessions", () => {
  const trails = [trail("q", 1, true), trail("x", 7)];
  expect(ids(together([chat("p", 2, true)], trails, "", true))).toBe("p");
  expect(ids(together([chat("p", 2, true)], trails, "", false))).toBe("p q x");
});

it("merges by name and by least recent, and lists either kind alone", () => {
  const chats = [chat("Apple", 1), chat("cherry", 5)];
  const trails = [trail("Banana", 3)];
  expect(ids(together(chats, trails, "name", false))).toBe("Apple Banana cherry");
  expect(ids(together(chats.toReversed(), trails, "nameReverse", false))).toBe(
    "cherry Banana Apple",
  );
  expect(ids(together(chats, trails, "activeReverse", false))).toBe("Apple Banana cherry");
  expect(ids(together([], trails, "steps", false))).toBe("Banana");
  expect(ids(together(chats, [], "newest", true))).toBe("Apple cherry");
});

it("ticks and deletes no session still waiting behind a page of chats", () => {
  const chats = [chat("a", 9), chat("b", 5)],
    trails = [trail("x", 7), trail("waiting", 1)];
  const listed = together(chats, trails, "", true);
  const all = everyId(listed);
  expect([...all]).toEqual(["a", "x", "b"]);
  const picked = ticked(listed, all);
  expect(picked.chats.map((c) => c.id)).toEqual(["a", "b"]);
  expect(picked.trails.map((t) => t.ref)).toEqual(["x"]);
  // Nor one ticked before it went back to waiting.
  expect(ticked(listed, new Set(["waiting"])).trails).toEqual([]);
});
