import assert from "node:assert/strict";
import test from "node:test";

import { loraPromptMetadata } from "./catalogue.ts";
import { negativeUnused, recommendedNegative, withLoraTriggers } from "./prompts.ts";

test("the catalogue keeps up to ten LoRA tags and its own negative", () => {
  assert.deepEqual(
    loraPromptMetadata({
      tags: [" a ", "", 3, ...Array.from({ length: 12 }, (_, i) => `t${i}`)],
      negative: " smudge ",
    }),
    {
      tags: ["a", "t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"],
      negative: "smudge",
    },
  );
  assert.deepEqual(loraPromptMetadata({ tags: [] }), {});
});

test("enabled LoRAs' trigger words lead the prompt in stack order, once each, unless already said", () => {
  const infos = {
    first: { triggers: ["ohwx"] },
    second: { triggers: ["glowfx", "[]", "OHWX"] },
    said: { triggers: ["Dusk"] },
    off: { triggers: ["offword"] },
    disabled: { triggers: ["unused"] },
    chosen: { triggers: ["mist", "rain", "snow"] },
  };
  const stack = [
    { name: "second" },
    { name: "first", triggers: true },
    { name: "said" },
    { name: "off", triggers: false },
    { name: "disabled", enabled: false },
    // Only the words switched on, in the catalogue's order.
    { name: "chosen", triggers: ["Snow", "mist"] },
  ];
  assert.equal(
    withLoraTriggers("A harbour at dusk.", stack, infos),
    "glowfx, OHWX, mist, snow, A harbour at dusk.",
  );
  assert.equal(
    withLoraTriggers("ohwx, a harbour at dusk", stack, infos),
    "glowfx, mist, snow, ohwx, a harbour at dusk",
  );
  assert.equal(withLoraTriggers("A harbour", [], infos), "A harbour");
});

test("a slider adds only the trigger word for the end its strength points to", () => {
  const infos = {
    "Breasts_Slider.safetensors": { triggers: ["large breasts.", "small breasts."] },
  };
  const run = (strength: number) =>
    withLoraTriggers("A portrait", [{ name: "Breasts_Slider.safetensors", strength }], infos);
  assert.equal(run(0.8), "large breasts., A portrait");
  assert.equal(run(-1), "small breasts., A portrait");
});

test("zero weight leaves the prompt unchanged and triggers match whole phrases", () => {
  const infos = { art: { triggers: ["art", "fine grain", "<mva>"] } };
  const prompt = "A cart with FINE\nGRAIN, <mva> front view";
  assert.equal(withLoraTriggers(prompt, [{ name: "art", strength: 0 }], infos), prompt);
  assert.equal(withLoraTriggers(prompt, [{ name: "art", strength: 1 }], infos), `art, ${prompt}`);
});

test("a recommended negative fills above cfg 1 with the LoRAs' own; optional and none never do", () => {
  const recommended = { negative: { effect: "recommended", default: "blurry" } };
  const infos = { a: { negative: "colour bleed" }, b: {} };
  assert.equal(
    recommendedNegative(recommended, { cfg: 4, stack: [{ name: "a" }, { name: "b" }], infos }),
    "blurry, colour bleed",
  );
  assert.equal(recommendedNegative(recommended, { cfg: 1 }), "");
  assert.equal(
    recommendedNegative(recommended, { cfg: 4, stack: [{ name: "a", strength: 0 }], infos }),
    "blurry",
  );
  assert.equal(recommendedNegative(recommended, { cfg: 4, takesNegative: false }), "");
  assert.equal(
    recommendedNegative({ negative: { effect: "optional", default: "blurry" } }, { cfg: 4 }),
    "",
  );
  assert.equal(recommendedNegative({}, { cfg: 4 }), "");
  assert.equal(negativeUnused({ negative: { effect: "none" } }), true);
  assert.equal(negativeUnused({}), false);
});
