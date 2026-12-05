import { expect, test } from "vitest";

import type { DeckCard } from "./deck.ts";
import type { DreamItem } from "./queries";
import { deckJudgement, verdictNames } from "./verdicts.ts";

const items = (...ids: string[]) => ids.map((id) => ({ id, type: "image" }) as DreamItem);
const pair: DeckCard = {
  kind: "pair",
  key: "p",
  pairId: "p",
  question: "?",
  items: items("a", "b"),
};
const set: DeckCard = {
  kind: "set",
  key: "s",
  setId: "s",
  title: "Set",
  item: items("1")[0],
  items: items("1", "2", "3"),
};
const single: DeckCard = { kind: "dream", key: "d", item: items("d")[0] };
const library: DeckCard = { kind: "library", key: "l", item: items("l")[0] };

test("verdict names follow the picks and the side shown", () => {
  expect(verdictNames(single, 0, [])).toStrictEqual({
    pass: "Pass",
    like: "Like",
    accept: "Accept",
  });
  expect(verdictNames(library, 0, []).pass).toBe("Dislike");
  expect(verdictNames(pair, 1, [])).toStrictEqual({
    pass: "Pass Both",
    like: "Like B",
    accept: "Accept Both",
  });
  expect(verdictNames(pair, 0, [0]).accept).toBe("Accept A");
  expect(verdictNames(set, 0, [2, 0])).toStrictEqual({
    pass: "Pass All",
    like: "Like 1 & 3",
    accept: "Accept 1 & 3",
  });
  expect(verdictNames(set, 0, [0, 1, 2]).accept).toBe("Accept All");
});

test("Accept keeps the picks and Like keeps and rates them, passing the rest", () => {
  expect(deckJudgement(pair, "accept", {}).verdict).toBe("both");
  expect(deckJudgement(pair, "accept", { picked: [1] }).verdict).toBe("b");
  expect([
    deckJudgement(pair, "like", { side: 1 }).verdict,
    deckJudgement(pair, "like", {}).superLike,
  ]).toStrictEqual(["b", true]);
  expect(deckJudgement(pair, "pass", { reason: "glitch" }).passReason).toBe("glitch");
  expect(deckJudgement(set, "accept", { picked: [0, 2] })).toStrictEqual({
    card: set,
    verdict: "keep",
    overrides: { 2: "discard" },
    side: 0,
    picked: [0, 2],
  });
  const liked = deckJudgement(set, "like", { picked: [2, 1] });
  expect("likedId" in liked && liked.likedId).toBe("2");
  expect("overrides" in liked && liked.overrides).toStrictEqual({ 1: "discard", 3: "like" });
  const shown = deckJudgement(set, "like", { side: 1 });
  expect("likedId" in shown && shown.likedId).toBe("2");
  expect("overrides" in shown).toBe(false);
  expect(deckJudgement(single, "pass", {}).passReason).toBe("skip");
  expect(deckJudgement(library, "pass", {}).passReason).toBeUndefined();
});

test("Sides liked on their own stay kept and liked, and Pass passes only the rest", () => {
  expect(verdictNames(set, 0, [], [1]).pass).toBe("Pass Rest");
  const pass = deckJudgement(pair, "pass", { liked: [1], reason: "glitch" });
  expect([pass.verdict, "likedSides" in pass && pass.likedSides, pass.passReason]).toStrictEqual([
    "b",
    ["b"],
    undefined,
  ]);
  const accept = deckJudgement(pair, "accept", { picked: [0], liked: [1] });
  expect([accept.verdict, "likedSides" in accept && accept.likedSides]).toStrictEqual([
    "ab",
    ["b"],
  ]);
  const like = deckJudgement(pair, "like", { side: 0, liked: [1] });
  expect([like.verdict, "likedSides" in like && like.likedSides]).toStrictEqual(["ab", ["a", "b"]]);
  const discard = deckJudgement(set, "pass", { liked: [2] });
  expect("overrides" in discard && discard.overrides).toStrictEqual({ 3: "like" });
  const kept = deckJudgement(set, "accept", { picked: [0], liked: [2] });
  expect("overrides" in kept && kept.overrides).toStrictEqual({ 2: "discard", 3: "like" });
});
