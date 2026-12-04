import assert from "node:assert/strict";
import test from "node:test";

import type { DeckCard } from "./deck.ts";
import type { DreamItem } from "./queries";
import { deckJudgement, memberJudgement, verdictNames } from "./verdicts.ts";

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
  assert.deepEqual(verdictNames(single, 0, []), { pass: "Pass", like: "Like", accept: "Accept" });
  assert.equal(verdictNames(library, 0, []).pass, "Dislike");
  assert.deepEqual(verdictNames(pair, 1, []), {
    pass: "Pass Both",
    like: "Like B",
    accept: "Accept Both",
  });
  assert.equal(verdictNames(pair, 0, [0]).accept, "Accept A");
  assert.deepEqual(verdictNames(set, 0, [2, 0]), {
    pass: "Pass All",
    like: "Like 1 & 3",
    accept: "Accept 1 & 3",
  });
  assert.equal(verdictNames(set, 0, [0, 1, 2]).accept, "Accept All");
});

test("Accept keeps the picks and Like keeps and rates them, passing the rest", () => {
  assert.equal(deckJudgement(pair, "accept", {}).verdict, "both");
  assert.equal(deckJudgement(pair, "accept", { picked: [1] }).verdict, "b");
  assert.deepEqual(
    [deckJudgement(pair, "like", { side: 1 }).verdict, deckJudgement(pair, "like", {}).superLike],
    ["b", true],
  );
  assert.equal(deckJudgement(pair, "pass", { reason: "glitch" }).passReason, "glitch");
  assert.deepEqual(deckJudgement(set, "accept", { picked: [0, 2] }), {
    card: set,
    verdict: "keep",
    overrides: { 2: "discard" },
    side: 0,
    picked: [0, 2],
  });
  const liked = deckJudgement(set, "like", { picked: [2, 1] });
  assert.equal("likedId" in liked && liked.likedId, "2");
  assert.deepEqual("overrides" in liked && liked.overrides, { 1: "discard", 3: "like" });
  const shown = deckJudgement(set, "like", { side: 1 });
  assert.equal("likedId" in shown && shown.likedId, "2");
  assert.equal("overrides" in shown, false);
  assert.equal(deckJudgement(single, "pass", {}).passReason, "skip");
  assert.equal(deckJudgement(library, "pass", {}).passReason, undefined);
});

test("Sides liked on their own stay kept and liked, and Pass passes only the rest", () => {
  assert.equal(verdictNames(set, 0, [], [1]).pass, "Pass Rest");
  const pass = deckJudgement(pair, "pass", { liked: [1], reason: "glitch" });
  assert.deepEqual(
    [pass.verdict, "likedSides" in pass && pass.likedSides, pass.passReason],
    ["b", ["b"], undefined],
  );
  const accept = deckJudgement(pair, "accept", { picked: [0], liked: [1] });
  assert.deepEqual([accept.verdict, "likedSides" in accept && accept.likedSides], ["ab", ["b"]]);
  const like = deckJudgement(pair, "like", { side: 0, liked: [1] });
  assert.deepEqual([like.verdict, "likedSides" in like && like.likedSides], ["ab", ["a", "b"]]);
  const discard = deckJudgement(set, "pass", { liked: [2] });
  assert.deepEqual("overrides" in discard && discard.overrides, { 3: "like" });
  const kept = deckJudgement(set, "accept", { picked: [0], liked: [2] });
  assert.deepEqual("overrides" in kept && kept.overrides, { 2: "discard", 3: "like" });
});

test("Individual set and comparison ratings preserve accepted and liked members", () => {
  const ratings = memberJudgement(set, [
    { side: 0, verdict: "accept" },
    { side: 1, verdict: "like" },
    { side: 2, verdict: "pass" },
  ]);
  assert.equal(ratings.verdict, "keep");
  assert.deepEqual("overrides" in ratings && ratings.overrides, { 2: "like", 3: "discard" });
  const comparison = memberJudgement(pair, [
    { side: 0, verdict: "like" },
    { side: 1, verdict: "pass" },
  ]);
  assert.equal(comparison.verdict, "a");
  assert.deepEqual("likedSides" in comparison && comparison.likedSides, ["a"]);
});
