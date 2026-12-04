import assert from "node:assert/strict";
import test from "node:test";

import { aspectOf, galleryFiltersTest, sizeBandOf, topCaptionTags } from "./filters.ts";

const matchesGalleryFilters = (
  item: Parameters<NonNullable<ReturnType<typeof galleryFiltersTest>>>[0],
  filters: Parameters<typeof galleryFiltersTest>[0] = {},
) => galleryFiltersTest(filters)?.(item) ?? true;

const item = {
  model: "flux.safetensors",
  status: "done",
  prompt: "Qwen in the snow",
  settings: {
    modelName: "Flux Fast",
    profileId: "custom:landscape",
    workflow: "Landscape Photo",
    loras: [{ name: "film-grain.safetensors" }],
  },
};

test("structured filters match their own metadata and combine across fields", () => {
  assert.equal(
    matchesGalleryFilters(item, { model: "FLUX", workflow: "landscape", lora: "grain" }),
    true,
  );
  assert.equal(
    matchesGalleryFilters(item, { model: "landscape" }),
    false,
    "workflow identifiers are not model names",
  );
  assert.equal(
    matchesGalleryFilters(item, { model: "qwen" }),
    false,
    "a prompt mention is not a model match",
  );
  assert.equal(matchesGalleryFilters(item, { model: "flux", lora: "portrait" }), false);
  assert.equal(matchesGalleryFilters({ status: "failed" }, { model: "flux" }), false);
  assert.equal(matchesGalleryFilters(item, { workflow: "   " }), true);
});

test("pending jobs remain visible while filtering completed media", () => {
  assert.equal(
    matchesGalleryFilters({ status: "pending" }, { model: "unrelated", workflow: "missing" }),
    true,
  );
});

test("size bands follow the long edge without overlap, and aspects are orientations with a square tolerance", async () => {
  const item = (width: number, height: number, extra = {}) => ({
    status: "done",
    width,
    height,
    ...extra,
  });
  assert.deepEqual(
    [1024, 1025, 1536, 1537, 2048, 2049].map((edge) => sizeBandOf(item(edge, 512))),
    ["up-to-1k", "1k-1.5k", "1k-1.5k", "1.5k-2k", "1.5k-2k", "over-2k"],
  );
  assert.equal(sizeBandOf(item(768, 2048)), "1.5k-2k");
  assert.deepEqual(
    [
      [1024, 1024],
      [1024, 1000],
      [1000, 1024],
      [1344, 768],
      [768, 1344],
      [1000, 300],
    ].map(([w, h]) => aspectOf(item(w, h))),
    ["square", "square", "square", "landscape", "portrait", "landscape"],
  );

  // Unknown sizes stay unless a size or aspect filter is on; pending jobs always stay.
  const unknown = { status: "done" };
  assert.equal(matchesGalleryFilters(unknown, {}), true);
  assert.equal(matchesGalleryFilters(unknown, { size: "up-to-1k" }), false);
  assert.equal(
    matchesGalleryFilters({ status: "pending" }, { size: "over-2k", aspect: "square" }),
    true,
  );
  assert.equal(
    matchesGalleryFilters(item(2048, 2048), { size: "1.5k-2k", aspect: "square" }),
    true,
  );
  assert.equal(matchesGalleryFilters(item(2048, 2048), { size: "over-2k" }), false);
});

test("a filter with several values matches any of them, and filters still combine", async () => {
  const { filterValues, galleryFiltersTest } = await import("./filters.ts");
  assert.equal(matchesGalleryFilters(item, { model: ["sdxl", "flux"] }), true);
  assert.equal(matchesGalleryFilters(item, { model: ["sdxl", "wan"] }), false);
  assert.equal(
    matchesGalleryFilters(item, { model: ["sdxl", "flux"], lora: ["portrait"] }),
    false,
    "filters combine with AND",
  );
  assert.equal(
    matchesGalleryFilters(item, { lora: ["portrait", "grain"], workflow: "landscape" }),
    true,
  );
  assert.equal(matchesGalleryFilters(item, { model: [] }), true, "an empty list is no filter");
  const square = { status: "done", width: 1024, height: 1024 };
  assert.equal(
    matchesGalleryFilters(square, {
      size: ["over-2k", "up-to-1k"],
      aspect: ["landscape", "square"],
    }),
    true,
  );
  assert.equal(matchesGalleryFilters(square, { size: ["over-2k", "1.5k-2k"] }), false);
  assert.equal(matchesGalleryFilters(square, { aspect: ["landscape", "portrait"] }), false);
  assert.deepEqual(filterValues([" a ", "", null, "b"]), ["a", "b"]);
  assert.deepEqual(filterValues("x"), ["x"]);
  assert.equal(galleryFiltersTest({ model: [], size: "" }), null);
  assert.equal(typeof galleryFiltersTest({ aspect: ["square"] }), "function");
});

test("caption tags filter whole, any of them, and the facet lists the most used first", () => {
  const tagged = (...tags: string[]) => ({ status: "done", caption: { text: "", tags } });
  assert.equal(matchesGalleryFilters(tagged("beach", "sunset"), { tag: ["sunset", "snow"] }), true);
  assert.equal(matchesGalleryFilters(tagged("sunsets"), { tag: "sunset" }), false);
  assert.equal(matchesGalleryFilters({ status: "done" }, { tag: "beach" }), false);
  assert.deepEqual(
    topCaptionTags([tagged("beach", "sunset"), tagged("sunset", "sunset"), tagged("anchor")], 2),
    [
      { value: "sunset", label: "sunset", count: 2 },
      { value: "anchor", label: "anchor", count: 1 },
    ],
  );
});

test("origins use explicit provenance, match any selected origin and narrow pending work", () => {
  const dream = { ...item, dream: { state: "kept" } };
  const chat = { ...item, chat: { conversationId: "conversation" } };
  for (const result of [dream, { ...item, resultSet: { source: "dream" } }])
    assert.equal(matchesGalleryFilters(result, { origin: "dream" }), true);
  assert.equal(matchesGalleryFilters(chat, { origin: "chat" }), true);
  assert.equal(matchesGalleryFilters(chat, { origin: ["chat", "dream"] }), true);
  assert.equal(matchesGalleryFilters(chat, { origin: "dream" }), false);
  assert.equal(matchesGalleryFilters(dream, { origin: "chat" }), false);
  assert.equal(matchesGalleryFilters(dream, { origin: "dream", model: "wan" }), false);
  assert.equal(
    matchesGalleryFilters(
      { ...item, ...{ prompt: "a dream in a chat", assistant: { source: "ui" } } },
      { origin: "dream" },
    ),
    false,
    "prompt wording and assistant use do not establish an origin",
  );
  assert.equal(matchesGalleryFilters(item, { origin: "manual" }), false);
  assert.equal(matchesGalleryFilters({ ...chat, status: "pending" }, { origin: "dream" }), false);
  assert.equal(
    matchesGalleryFilters({ ...chat, status: "pending" }, { origin: "chat", model: "wan" }),
    true,
  );
});
