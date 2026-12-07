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

const judged = (card: DeckCard, action: "dislike" | "like" | "keep", state = {}) =>
  dreamFeedback({ card, action, side: 0, picked: [], liked: [], ...state });

test("a single result dislikes with its reason, likes and accepts as keep", () => {
  const card = deck("dream", [1]);
  expect(judged(card, "dislike", { reason: "glitch" })).toEqual({
    action: "dislike",
    reason: "glitch",
  });
  expect(judged(card, "like")).toEqual({ action: "like" });
  expect(judged(card, "keep")).toEqual({ action: "keep" });
  expect(verdictNames(card, 0, [])).toEqual({ dislike: "Dislike", like: "Like", keep: "Accept" });
});

test("Gallery Review names its third answer Skip", () => {
  expect(verdictNames(deck("library", [1]), 0, [])).toEqual({
    dislike: "Dislike",
    like: "Like",
    keep: "Skip",
  });
});

test("a set with nothing picked keeps every member and likes the one shown", () => {
  const card = deck("set", [1, 2]);
  expect(judged(card, "dislike")).toEqual({ action: "dislike" });
  expect(judged(card, "like", { side: 1 })).toEqual({
    action: "members",
    members: { 1: "keep", 2: "like" },
  });
  expect(verdictNames(card, 1, [])).toEqual({
    dislike: "Dislike Both",
    like: "Like 2",
    keep: "Accept Both",
  });
});

test("a set keeps its picks, discards the rest and keeps side likes whatever the verdict", () => {
  const card = deck("set", [1, 2, 3]);
  expect(judged(card, "keep")).toEqual({ action: "keep" });
  expect(judged(card, "keep", { picked: [0, 2] })).toEqual({
    action: "members",
    members: { 1: "keep", 2: "pass", 3: "keep" },
  });
  expect(judged(card, "dislike", { liked: [1] })).toEqual({
    action: "members",
    members: { 1: "pass", 2: "like", 3: "pass" },
    reason: "skip",
  });
  expect(verdictNames(card, 0, [], [1]).dislike).toBe("Dislike Rest");
});
