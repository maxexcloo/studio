import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  loraCompatibility,
  loraDefaultStrength,
  loraName,
  loraRejection,
  loraStrengthChoices,
  loraStrengthIssue,
  loraStrengthRange,
  loraStrengthSweep,
} from "../../shared/profiles.ts";
import { type LoraInfo, enrichLocalLoraInfo, optionalLoraPolicyIssue } from "./catalogue.ts";
import { compatibleLoras, strengthRange } from "./policy.ts";

const profile = {
  id: "custom:fl",
  family: "minimax_h3",
  baseModel: "models/h3.safetensors",
  recipe: { conditioning: "FL2VA" },
};
const effect = {
  families: ["minimax_h3"],
  compatibility: { conditionings: ["FL2VA"], unlisted: "other" },
};

test("explicit conditioning support separates FL and Ref without changing family-only compatibility", () => {
  assert.equal(loraCompatibility(effect, profile), "fits");
  assert.equal(
    loraCompatibility(effect, { ...profile, recipe: { conditioning: "Ref2VA" } }),
    "other",
  );
  assert.equal(loraCompatibility(effect, { ...profile, recipe: undefined }), "unknown");
  assert.equal(
    loraCompatibility(
      { families: effect.families },
      { ...profile, recipe: { conditioning: "Ref2VA" } },
    ),
    "fits",
  );
  assert.match(
    optionalLoraPolicyIssue({ name: "effect", strength: 1 }, effect, {
      ...profile,
      recipe: { conditioning: "Ref2VA" },
    }),
    /conditioning variant/,
  );
});

test("Boogu verified base and turbo targets leave unverified edit variants available with a warning", () => {
  const info = {
    families: ["boogu"],
    compatibility: { baseModels: ["boogu_base.safetensors", "boogu_turbo.safetensors"] },
  };
  const base = { family: "boogu", defaults: { model: "models/boogu_base.safetensors" } };
  assert.equal(loraCompatibility(info, base), "fits");
  const edit = { ...base, defaults: { model: "boogu_edit.safetensors" } };
  assert.equal(loraCompatibility(info, edit), "unknown");
  assert.equal(optionalLoraPolicyIssue({ name: "effect", strength: 1 }, info, edit), "");
  assert.equal(loraCompatibility(undefined, edit), "unknown");
});

test("Radiance runs a LoRA of its family on an unlisted base and refuses one of unknown family", () => {
  const radiance = {
    family: "flux3",
    loraAdapter: "radiance-tags-v1",
    loraBase: { model: "flux-3-image-klein-bf16", family: "flux3", accepts: true },
  };
  const listed = {
    families: ["flux3"],
    compatibility: { baseModels: ["flux-3-image-klein-iq8r"], unlisted: "unknown" },
  };
  assert.equal(loraCompatibility(listed, radiance), "unknown");
  assert.equal(loraRejection(listed, radiance), "");
  assert.equal(loraRejection({ families: [] }, radiance), "unknown");
  assert.equal(loraRejection({ families: [] }, { ...radiance, loraAdapter: undefined }), "");
});

test("exact profile and model allowlists are combined, with missing context marked unknown", () => {
  const info = {
    families: effect.families,
    compatibility: { baseModels: ["h3.safetensors"], profileIds: ["custom:fl"], unlisted: "other" },
  };
  assert.equal(loraCompatibility(info, profile), "fits");
  assert.equal(loraCompatibility(info, { ...profile, id: "custom:other" }), "other");
  assert.equal(loraCompatibility(info, { family: "minimax_h3" }), "unknown");
  assert.equal(
    loraCompatibility(info, { family: "minimax_h3", id: "custom:fl", model: "custom:fl" }),
    "unknown",
  );
});

test("only valid explicit publisher strength bounds replace fallback controls", () => {
  const info = { strengthRange: { min: -3, max: 10, step: 0.05 } };
  assert.deepEqual(strengthRange(info), info.strengthRange);
  assert.deepEqual(strengthRange({ strengthRange: { min: -3, max: 10 } }), {
    min: -3,
    max: 10,
    step: 0.05,
  });
  assert.equal(strengthRange({ strengthRange: { min: -3, max: 10, step: 0 } }), null);
  assert.equal(strengthRange({}), null);
  assert.equal(optionalLoraPolicyIssue({ name: "slider", strength: 10 }, info, profile), "");
  assert.match(
    optionalLoraPolicyIssue({ name: "slider", strength: 11 }, info, profile),
    /-3 to 10/,
  );
  assert.equal(optionalLoraPolicyIssue({ name: "unknown", strength: 2 }, {}, profile), "");
  assert.match(optionalLoraPolicyIssue({ name: "unknown", strength: 10 }, {}, profile), /0 to 2/);
});

test("every strength a LoRA is offered or given lies within the range the server accepts", () => {
  const cases = [
    {},
    { strengthRange: { min: 0.5, max: 1.2, step: 0.05, default: 0.8 } },
    { strengthRange: { min: -5, max: 5, step: 0.05 } },
    { strengthRange: { min: 0, max: 1, step: 0.05 }, recommendedStrength: 1.4 },
    { recommendedStrength: 3 },
    { strengthRange: { min: 0.123, max: 0.127, default: 0.125, step: 0.001 } },
  ];
  for (const info of cases) {
    const { min, max } = loraStrengthRange(info);
    const label = JSON.stringify(info);
    const offered = [loraDefaultStrength(info), ...loraStrengthChoices(info)];
    for (const strength of offered) assert.equal(loraStrengthIssue(info, strength), "", label);
    assert.ok([0, ...offered].includes(min) && offered.includes(max), label);
    assert.ok(!loraStrengthChoices(info).includes(0), "Without LoRA is its own choice");
    assert.ok(loraStrengthChoices(info).length <= 11, label);
    const sweep = loraStrengthSweep(info);
    assert.equal(sweep[0], 0, label);
    assert.ok(sweep.slice(1).includes(loraDefaultStrength(info)), label);
  }
  // An unpublished range widens to take in the recommendation; a published one clamps it.
  assert.deepEqual(loraStrengthRange({ recommendedStrength: 3 }), { min: 0, max: 3, step: 0.05 });
  assert.equal(loraDefaultStrength(cases[3]), 1);
  assert.deepEqual(loraStrengthChoices(cases[1]), [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2]);
  assert.deepEqual(loraStrengthSweep(cases[1]), [0, 0.7, 0.8, 0.9]);
  assert.deepEqual(
    loraStrengthSweep({ strengthRange: { min: -2, max: 2, default: 0 } }),
    [0, -0.5, 0.5],
  );
  assert.equal(
    loraStrengthIssue({ title: "Glow", ...cases[1] }, 1.3),
    "Glow supports strength 0.5 to 1.2.",
  );
});

test("local and provider policy enrichment retains explicit constraints without fabricating family evidence", () => {
  const entry = {
    compatibility: { conditionings: ["FL2VA"], unlisted: "other" },
    strengthRange: { min: -10, max: 10, step: 0.1 },
  };
  const enriched = enrichLocalLoraInfo(
    { families: ["minimax_h3"] },
    "effect",
    { effect: entry },
    () => [],
    { minimax_h3: { label: "MiniMax H3" } },
  );
  assert.deepEqual(enriched.compatibility, entry.compatibility);
  assert.deepEqual(enriched.strengthRange, entry.strengthRange);
  assert.deepEqual(enriched.families, ["minimax_h3"]);
});

test("packaged server catalogue imports and applies policy without a source tree", async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "studio-packaged-lora-policy-"));
  try {
    const server = path.join(scratch, "backend", "lora");
    fs.mkdirSync(server, { recursive: true });
    fs.mkdirSync(path.join(scratch, "shared"));
    fs.writeFileSync(path.join(scratch, "package.json"), JSON.stringify({ type: "module" }));
    for (const name of [
      "policy.ts",
      "catalogue.ts",
      "../../shared/profiles.ts",
      "../../shared/titles.ts",
    ]) {
      fs.copyFileSync(fileURLToPath(new URL(name, import.meta.url)), path.join(server, name));
    }
    assert.equal(fs.existsSync(path.join(scratch, "frontend")), false);
    const packaged = await import(pathToFileURL(path.join(server, "catalogue.ts")).href);
    assert.match(
      packaged.optionalLoraPolicyIssue({ name: "effect", strength: 1 }, effect, {
        ...profile,
        recipe: { conditioning: "Ref2VA" },
      }),
      /conditioning variant/,
    );
    assert.equal(
      packaged.optionalLoraPolicyIssue({ name: "effect", strength: 1 }, effect, profile),
      "",
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("adapters fit imported profiles' family spellings (FLUX.3 Klein, hyphenated ids)", () => {
  assert.equal(loraCompatibility({ families: ["minimax_h3"] }, { family: "minimax-h3" }), "fits");
  assert.equal(loraCompatibility({ families: ["flux3"] }, { family: "flux3" }), "fits");
  assert.equal(loraCompatibility({ families: ["flux3"] }, { family: "flux3_klein" }), "fits");
  assert.equal(loraCompatibility({ families: ["flux3_klein"] }, { family: "flux3" }), "fits");
  assert.equal(loraCompatibility({ families: ["flux3"] }, { family: "flux1" }), "other");
});

// A Krea 2 derivative profile.
const tesserafine = {
  id: "custom:bento-image-tesserafine-turbo-int8-convrot",
  family: "krea2",
  label: "Tesserafine Turbo V1.0 · Fast · 8 Steps · Optional Reference · INT8",
  defaults: { model: "tesserafine-turbo.safetensors" },
};
const zimageStyle = { families: ["zimage"], base: "Z-Image", title: "zimage_style" };

test("a LoRA for another family is refused on submit, whether or not its publisher lists variants", () => {
  assert.equal(loraCompatibility(zimageStyle, tesserafine), "other");
  assert.match(
    optionalLoraPolicyIssue(
      { name: "zimage_style.safetensors", strength: 1 },
      zimageStyle,
      tesserafine,
    ),
    /^zimage_style is for Z-Image, not Tesserafine Turbo V1\.0 · Fast/,
  );
  assert.equal(
    optionalLoraPolicyIssue(
      { name: "krea.safetensors", strength: 1 },
      { families: ["krea2"] },
      tesserafine,
    ),
    "",
  );
  assert.equal(
    optionalLoraPolicyIssue(
      { name: "unread.safetensors", strength: 1 },
      { families: [] },
      tesserafine,
    ),
    "",
    "unverified LoRAs stay usable",
  );
  assert.equal(
    optionalLoraPolicyIssue({ name: "custom.safetensors", strength: 1 }, zimageStyle, {
      family: "custom",
    }),
    "",
    "an imported workflow without a family is unknown",
  );
});

test("compatibleLoras drops only other-family LoRAs from reused settings and counts them", () => {
  const infos: Record<string, LoraInfo> = {
    "zimage_style.safetensors": zimageStyle,
    "krea-style.safetensors": { families: ["krea2"] },
    "unread.safetensors": { families: [] },
  };
  const stack = [
    { name: "krea-style.safetensors", strength: 0.8, enabled: true },
    { name: "zimage_style.safetensors", strength: 1, enabled: true },
    { name: "unread.safetensors", strength: 0.5, enabled: false },
    { name: "missing.safetensors", strength: 0.5 },
  ];
  const result = compatibleLoras(stack, infos, tesserafine);
  assert.deepEqual(
    result.loras,
    [stack[0], stack[2], stack[3]],
    "order and shape are kept; unknown entries stay",
  );
  assert.equal(result.dropped, 1);
  assert.deepEqual(result.droppedNames, ["zimage_style.safetensors"]);
  assert.deepEqual(
    compatibleLoras(
      ["zimage_style.safetensors", "krea-style.safetensors"],
      (name) => infos[name],
      tesserafine,
    ),
    {
      loras: ["krea-style.safetensors"],
      dropped: 1,
      droppedNames: ["zimage_style.safetensors"],
    },
  );
  assert.deepEqual(compatibleLoras(undefined, infos, tesserafine), {
    loras: [],
    dropped: 0,
    droppedNames: [],
  });
  assert.equal(
    compatibleLoras(stack, infos, { ...tesserafine, family: "zimage" }).droppedNames[0],
    "krea-style.safetensors",
  );
});

test("a LoRA reads by its catalogue title, else a cleaned Title Case stem", () => {
  assert.equal(loraName("pawg_krea2.safetensors", { title: "PAWG Krea 2" }), "PAWG Krea 2");
  assert.equal(loraName("loras/krea/soft_light-v3.safetensors"), "Soft Light V3");
  assert.equal(loraName("detailer.gguf", { title: "   " }), "Detailer");
});
