import type { StoreGallerySet } from "studio-web/types";
import { expect, test } from "vitest";

import { foldRuns } from "./runFolds";

const gallerySet = (id: string, extra: Partial<StoreGallerySet> = {}): StoreGallerySet => ({
  hasVideo: false,
  id,
  latest: 0,
  members: 1,
  model: "fixture",
  name: id,
  origin: "composer",
  ...extra,
});

const chat = (id: string, ref: string) => gallerySet(id, { origin: "chat", originRef: ref });

test("runs in a row from one thread fold under it, and the rest share a grid", () => {
  const folds = foldRuns([
    chat("a", "c1"),
    chat("b", "c1"),
    gallerySet("c"),
    chat("d", "c2"),
    gallerySet("e", { origin: "dream" }),
    chat("f", "c1"),
  ]);
  expect(folds.map((fold) => [fold.thread, fold.runs.map((run) => run.id).join("")])).toEqual([
    ["chat:c1", "ab"],
    [undefined, "cdef"],
  ]);
});
