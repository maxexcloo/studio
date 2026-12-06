import { expect, test } from "vitest";

import type { DeckCard } from "./deck.ts";
import { dreamFeedback, verdictNames } from "./verdicts.ts";

const deck = (kind: DeckCard["kind"], ids: number[]) =>
  ({
    key: "card:7",
    kind,
    members: ids.map((id) => ({ id: String(id), type: "image" })),
    title: "A lake at dawn",
  }) as DeckCard;

const judged = (card: DeckCard, action: "pass" | "like" | "accept", state = {}) =>
  dreamFeedback({ card, action, side: 0, picked: [], liked: [], ...state });

test("a single result passes with its reason, likes as love and accepts as keep", () => {
  const card = deck("dream", [1]);
  expect(judged(card, "pass", { reason: "glitch" })).toEqual({
    action: "pass",
    reason: "glitch",
  });
  expect(judged(card, "like")).toEqual({ action: "love" });
  expect(judged(card, "accept")).toEqual({ action: "keep" });
});

test("a set with nothing picked keeps every member and likes the one shown", () => {
  const card = deck("set", [1, 2]);
  expect(judged(card, "pass")).toEqual({ action: "pass" });
  expect(judged(card, "like", { side: 1 })).toEqual({
    action: "members",
    members: { 1: "keep", 2: "like" },
  });
  expect(verdictNames(card, 1, [])).toEqual({
    pass: "Pass Both",
    like: "Like 2",
    accept: "Accept Both",
  });
});

test("a set keeps its picks, passes the rest and keeps side likes whatever the verdict", () => {
  const card = deck("set", [1, 2, 3]);
  expect(judged(card, "accept")).toEqual({ action: "keep" });
  expect(judged(card, "accept", { picked: [0, 2] })).toEqual({
    action: "members",
    members: { 1: "keep", 2: "pass", 3: "keep" },
  });
  expect(judged(card, "pass", { liked: [1] })).toEqual({
    action: "members",
    members: { 1: "pass", 2: "like", 3: "pass" },
  });
  expect(verdictNames(card, 0, [], [1]).pass).toBe("Pass Rest");
});
