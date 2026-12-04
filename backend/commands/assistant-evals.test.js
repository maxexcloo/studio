import assert from "node:assert/strict";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

// Isolated from the real data folder, with a synthetic Uncensored preset so the eval set's
// "uncensored-couple" case resolves: the live deployment's own uncensored wording is not test data.
process.env.STUDIO_DATA_DIR = temporaryFolder("studio-assistant-evals-");
const { seedUncensoredStyles } = await import("../fixtures/uncensored-styles.ts");
const { loadEvals, runEvals, scoreAnimate, scoreLoras, scoreNegative, scoreRewrite } =
  await import("./assistant-evals.ts");
seedUncensoredStyles(process.env.STUDIO_DATA_DIR);

test("the eval set has 22 rewrite, 15 LoRA, 5 negative and 6 animate cases with unique ids", () => {
  const evals = loadEvals();
  assert.deepEqual(
    [
      evals.rewrite.cases.length,
      evals.loras.cases.length,
      evals.negative.cases.length,
      evals.animate.cases.length,
    ],
    [22, 15, 5, 6],
  );
  const ids = Object.values(evals).flatMap((set) => set.cases.map((item) => item.id));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(evals.loras.catalogue.length >= 10, "a frozen catalogue snapshot");
});

test("every recorded reply passes the scorer when replayed through the engine", async () => {
  const { results, passed, total } = await runEvals();
  const failed = Object.values(results)
    .flat()
    .filter((item) => !item.ok)
    .map(
      (item) =>
        `${item.id}: ${item.checks
          .filter((check) => !check.ok)
          .map((check) => `${check.name}${check.detail ? ` (${check.detail})` : ""}`)
          .join("; ")}`,
    );
  assert.deepEqual(failed, []);
  assert.equal(passed, total);
});

test("the scorer catches dropped subjects and quotes, setting words, spelling, missing tone, length and preambles", () => {
  const item = {
    id: "x",
    prompt: 'a sign reading "Open Late" on a bar',
    preset: "portrait",
    expect: { keep: ["bar"] },
  };
  const failing = (output) =>
    scoreRewrite(item, output)
      .checks.filter((check) => !check.ok)
      .map((check) => check.name);
  assert.deepEqual(
    failing('Portrait of a man at a bar with a sign reading "Open Late", 35mm lens.'),
    [],
  );
  assert.deepEqual(
    failing('Portrait of a man at a pub with a sign reading "Open Late", 35mm lens.'),
    ['keeps "bar"'],
  );
  assert.deepEqual(
    failing('Portrait of a man at a bar with a sign reading "OPEN LATE", 35mm lens.'),
    ['quotes "Open Late" exactly'],
  );
  assert.deepEqual(
    failing('Portrait of a man at a bar, sign reading "Open Late", 16:9, 4K, turbo.'),
    ["no setting words"],
  );
  assert.deepEqual(
    failing('Portrait of a man at a bar with a grey sign reading "Open Late", 35mm lens.'),
    ["American spelling"],
  );
  assert.deepEqual(failing('A painting of a bar with a sign reading "Open Late".'), [
    "portrait tone",
  ]);
  assert.deepEqual(
    failing('Here is a portrait of a man at a bar with a sign reading "Open Late".'),
    ["no preamble"],
  );
  assert.deepEqual(
    scoreRewrite({ id: "c", prompt: "a cat", preset: "concise" }, "cat ".repeat(50))
      .checks.filter((check) => !check.ok)
      .map((check) => check.name),
    ["at most 45 words"],
  );
  assert.equal(
    scoreRewrite({ id: "u", prompt: "a cat", preset: "enhance" }, "a cat").ok,
    false,
    "unchanged is not a rewrite",
  );
});

test("the LoRA and negative scorers check expected, forbidden, unused and subjects", () => {
  const item = { id: "l", expected: ["a"], forbidden: ["b"] };
  assert.equal(scoreLoras(item, [{ name: "a" }]).ok, true);
  assert.equal(scoreLoras(item, [{ name: "a" }, { name: "b" }]).ok, false);
  assert.equal(scoreLoras(item, []).ok, false);
  assert.equal(
    scoreLoras({ id: "n", expected: [], forbidden: [] }, [{ name: "c" }]).ok,
    false,
    "nothing expected means nothing suggested",
  );
  assert.equal(
    scoreNegative({ id: "u", expect: { unused: true } }, { negative: "blurry", unused: false }).ok,
    false,
  );
  assert.equal(
    scoreNegative(
      { id: "v", expect: { include: ["blurry"], avoid: ["dog"] } },
      { negative: "blurry, dog" },
    ).ok,
    false,
  );
});

test("the animate scorer catches labels on a wrapped profile, missing sections, filler, a replay and speech on a silent model", () => {
  const body =
    "The camera pushes in slowly as she lifts the cup, steam curling past her face with a soft hiss. ".repeat(
      5,
    );
  const failing = (expect, output) =>
    scoreAnimate({ id: "a", expect }, output)
      .checks.filter((check) => !check.ok)
      .map((check) => check.name);
  assert.deepEqual(failing({ sections: [] }, body), []);
  assert.deepEqual(failing({ sections: [] }, `overall_soundscape: ${body}`), ["no section labels"]);
  assert.deepEqual(failing({ sections: ["detailed_description", "overall_soundscape"] }, body), [
    "every section in order",
  ]);
  assert.deepEqual(failing({}, `${body} Smooth, cinematic.`), ["no filler"]);
  assert.deepEqual(failing({ avoid: ["lifts the cup"] }, body), ['moves on from "lifts the cup"']);
  assert.deepEqual(failing({ silent: true }, `${body} She says, "Morning."`), ["no dialogue"]);
  assert.deepEqual(failing({ noDialogue: true }, `${body} She says <d>[English] Morning.</d>`), [
    "no dialogue",
  ]);
  assert.deepEqual(
    failing({ dialogue: "Morning." }, `${body} She says <d>[English] Morning.</d>`),
    [],
  );
  assert.deepEqual(
    failing(
      { dialogue: "Morning.", dialogueCount: 1 },
      `${body} She says "Morning." twice: "Morning."`,
    ),
    ['preserves dialogue "Morning."'],
  );
  assert.deepEqual(failing({ sequence: ["steam", "her face"] }, body), []);
  assert.deepEqual(failing({ sequence: ["steam", ["her eyes", "her face"]] }, body), []);
  const oneBeat = body.split(".")[0];
  assert.deepEqual(
    failing({ sequence: ["her face", ["raises the cup", "lifts the cup"]], minWords: 1 }, oneBeat),
    ['shows "raises the cup" in order'],
  );
  assert.deepEqual(failing({ sequence: ["soft hiss", "lifts the cup"], minWords: 1 }, oneBeat), [
    'shows "lifts the cup" in order',
  ]);
});
