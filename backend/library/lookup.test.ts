import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import type { CivitaiVersion } from "../civitai/import.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-library-lookup-runtime-");
const { civitaiLicence, libraryPlacement, lookupLibrary } = await import("./lookup.ts");

const { model, versions } = JSON.parse(
  fs.readFileSync(new URL("../fixtures/civitai/model-versions.json", import.meta.url), "utf8"),
);
const json = async (pathname: string) => {
  if (pathname === "models/9")
    return { ...model, allowCommercialUse: ["Image"], allowNoCredit: false };
  if (pathname.startsWith("models?"))
    return {
      items: [
        {
          ...model,
          modelVersions: [
            { ...versions.public, id: 20 },
            { ...versions.paid, id: 30 },
          ],
        },
      ],
    };
  const id = Number(pathname.split("/")[1]);
  const version = Object.values(versions as Record<string, CivitaiVersion>).find(
    (item) => item.id === id,
  );
  if (!version) throw new Error("That Civitai resource is unavailable.");
  return version;
};
const deps: Parameters<typeof lookupLibrary>[1] = {
  json,
  inspect: async (want) => ({
    status: want.file === "watercolour-v2.safetensors" ? "installed" : "missing",
  }),
  families: (base) => (/krea/i.test(base) ? ["krea2"] : []),
  profiles: async () => [
    { id: "krea-fast", family: "krea2" },
    { id: "flux-fast", family: "flux" },
  ],
};

test("a lookup lists a Civitai model's versions and files with availability, licence and fit, without importing", async () => {
  const found = await lookupLibrary(
    { url: "https://civitai.com/models/9?modelVersionId=20" },
    deps,
  );
  assert.ok("versions" in found);
  assert.deepEqual("modelId" in found && [found.provider, found.modelId, found.title], [
    "civitai",
    9,
    "Watercolour Style",
  ]);
  assert.deepEqual(
    found.versions.map((version) => [
      version.versionId,
      version.current,
      version.available,
      version.reason,
    ]),
    [
      [30, false, false, "early-access"],
      [20, true, true, undefined],
      [17, false, true, undefined],
    ],
  );
  assert.deepEqual(
    found.files.map((file) => [file.name, file.folder, file.status, file.downloadable]),
    [["watercolour-v2.safetensors", "loras", "installed", true]],
  );
  assert.deepEqual(
    [found.families, found.profiles, "unverifiedProfiles" in found && found.unverifiedProfiles],
    [["krea2"], [], ["krea-fast"]],
  );
  assert.deepEqual(found.licence, {
    commercial: true,
    commercialUses: ["Image"],
    creditRequired: true,
    derivatives: null,
  });
  await assert.rejects(lookupLibrary({ url: "https://civitai.com/images/5" }, deps), /Import it/);
  await assert.rejects(lookupLibrary({}, deps), /link, or a query/);
});

test("LoRA lookup uses the exact file's policy and the backend's adapter base and conditioning", async () => {
  const variant = {
    id: "edit",
    family: "krea2",
    loraBase: { family: "krea2", model: "adapter-bf16", accepts: true },
    recipe: { conditioning: "reference" },
  };
  const found = await lookupLibrary(
    { url: "https://civitai.com/models/9?modelVersionId=20" },
    {
      ...deps,
      profiles: async () => [
        { id: "edit", family: "krea2", backendOptions: [{ ready: true, profile: variant }] },
        { ...variant, id: "wrong-conditioning", recipe: { conditioning: "first-last" } },
        { ...variant, id: "wrong-base", loraBase: { ...variant.loraBase, model: "other-bf16" } },
        { ...variant, id: "parked", backendOptions: [{ ready: false, profile: variant }] },
        { ...variant, id: "unknown", recipe: undefined },
        { ...variant, id: "disabled", capabilities: { lora: false } },
      ],
      adapter: ({ file }) =>
        file === "watercolour-v2.safetensors"
          ? {
              families: ["krea2"],
              compatibility: {
                baseModels: ["adapter-bf16"],
                conditionings: ["reference"],
                unlisted: "other",
              },
            }
          : null,
    },
  );
  assert.ok("versions" in found);
  assert.deepEqual(found.profiles, ["edit"]);
  assert.deepEqual("unverifiedProfiles" in found && found.unverifiedProfiles, ["unknown"]);
});

test("a search lists Civitai models with each version's availability", async () => {
  const asked: string[] = [];
  const found = await lookupLibrary(
    { query: "watercolour", type: "lora", baseModel: "Flux.1 D" },
    { ...deps, json: (pathname) => (asked.push(pathname), json(pathname)) },
  );
  // Civitai narrows the search by type and base model, and each version links what Import takes.
  assert.deepEqual(Object.fromEntries(new URLSearchParams(asked[0].split("?")[1])), {
    limit: "5",
    query: "watercolour",
    types: "LORA",
    baseModels: "Flux.1 D",
  });
  assert.equal(
    found.results![0].versions[0].links.civitaiCom,
    `https://civitai.com/models/${model.id}?modelVersionId=20`,
  );
  assert.equal(found.results!.length, 1);
  assert.deepEqual(
    found.results![0].versions.map((version) => [version.versionId, version.available]),
    [
      [20, true],
      [30, false],
    ],
  );
  assert.deepEqual(civitaiLicence({}), {
    commercial: null,
    creditRequired: null,
    derivatives: null,
  });
});

test("placement says where files live on the worker and where one file sits", () => {
  const inventory = () => ({
    files: [
      { path: "loras/glow.safetensors", size: 10, mtimeMs: 0, fingerprint: "" },
      { path: "unet/flux.safetensors", size: 20, mtimeMs: 0, fingerprint: "" },
    ],
    paused: [
      {
        id: "paused",
        file: "fixture",
        folder: "loras",
        label: "Fixture",
        status: "paused" as const,
        receivedBytes: 0,
        totalBytes: 1,
      },
    ],
    space: { folder: { free: 5, disk: "fixture" } },
    writable: true,
  });
  const worker = libraryPlacement({ key: "diffusion_models/flux.safetensors" }, { inventory });
  assert.deepEqual(worker, {
    storage: "worker",
    writable: true,
    space: { folder: { free: 5, disk: "fixture" } },
    files: { loras: 1, unet: 1 },
    paused: 1,
    file: {
      key: "diffusion_models/flux.safetensors",
      found: true,
      path: "unet/flux.safetensors",
      bytes: 20,
    },
  });
  assert.equal(
    libraryPlacement({ key: "loras/none.safetensors" }, { inventory }).file!.found,
    false,
  );
  assert.throws(
    () => libraryPlacement({ key: "loras/../secret" }, { inventory }),
    /A key is folder\/file/,
  );
  assert.throws(
    () => libraryPlacement({ key: "outputs/a.png" }, { inventory }),
    /A key is folder\/file/,
  );
});
