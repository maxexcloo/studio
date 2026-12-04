import assert from "node:assert/strict";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-library-downloads-");
const { resolveCatalogueInstall, resolveModelLink } = await import("./downloads.ts");

test("an install uses the pinned variant's checksum and preserves the catalogue name", async () => {
  const file = (id: number, digest: string, primary: boolean) => ({
    id,
    type: "Model",
    name: `source-${id}.safetensors`,
    primary,
    hashes: { SHA256: digest.repeat(64) },
  });
  const entry = {
    folder: "loras",
    file: "catalogued.safetensors",
    sha256: "b".repeat(64),
    links: { civitaiCom: "https://civitai.com/models/9?modelVersionId=17" },
  };
  const json = async (pathname: string) =>
    pathname === "models/9"
      ? { id: 9, type: "LORA" }
      : { id: 17, modelId: 9, files: [file(3, "a", true), file(4, "b", false)] };
  const spec = await resolveCatalogueInstall(entry, { json });
  assert.equal(spec.id, "civitai:17:4");
  assert.equal(spec.file, entry.file);
  await assert.rejects(
    resolveCatalogueInstall({ ...entry, sha256: "c".repeat(64) }, { json }),
    /not found/,
  );
});

test("Hugging Face preview pins a revision and requires the published checksum", async () => {
  const result = await resolveModelLink(
    "https://huggingface.co/owner/repo/blob/main/sub/style.safetensors",
    "loras",
    {
      request: async () =>
        Response.json({
          sha: "a".repeat(40),
          siblings: [
            { rfilename: "sub/style.safetensors", lfs: { sha256: "b".repeat(64), size: 15 } },
          ],
        }),
    },
  );
  assert.equal(
    result.url,
    `https://huggingface.co/owner/repo/resolve/${"a".repeat(40)}/sub/style.safetensors`,
  );
  assert.equal(result.sha256, "b".repeat(64));
  for (const url of [
    "https://huggingface.co/a/b/blob/main/file.safetensors?token=private",
    "http://huggingface.co/a/b/blob/main/file.safetensors",
    "https://other.example/model.safetensors",
  ])
    await assert.rejects(resolveModelLink(url), /without credentials/);
});

const model = { id: 9, name: "Style", type: "LORA", modelVersions: [{ id: 17 }] };
const version = {
  id: 17,
  modelId: 9,
  files: [{ id: 3, type: "Model", name: "style.safetensors", hashes: { SHA256: "c".repeat(64) } }],
};

test("Civitai alternate-domain model pages resolve their latest version with model type intact", async () => {
  const result = await resolveModelLink("https://civitai.red/models/9", "vae", {
    json: async (pathname) => {
      if (pathname === "models/9") return model;
      assert.equal(pathname, "model-versions/17");
      return version;
    },
  });
  assert.equal(result.folder, "loras");
  assert.match(result.url, /models\/17\?/);
  await assert.rejects(
    resolveModelLink("https://civitai.com/models/9?modelVersionId=18", "loras", {
      json: async (pathname) => (pathname === "models/9" ? model : { id: 18, modelId: 10 }),
    }),
    /another model/,
  );
});

test("Civitai model links refuse archived models with or without a pinned version", async () => {
  for (const query of ["", "?modelVersionId=17"]) {
    await assert.rejects(
      resolveModelLink(`https://civitai.com/models/9${query}`, "loras", {
        json: async (pathname) =>
          pathname === "models/9"
            ? { ...model, mode: "Archived", modelVersions: [version] }
            : { ...version, model: { type: "LORA" } },
      }),
      /creator archived this model/,
    );
  }
});
