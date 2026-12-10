import type { StoreGallerySet } from "studio-web/types";
import { expect, test } from "vitest";

import { foldRuns } from "./runFolds";

const gallerySet = (id: number, extra: Partial<StoreGallerySet> = {}): StoreGallerySet => ({
  hasVideo: false,
  id,
  latest: 0,
  members: 1,
  model: "fixture",
  name: `Set ${id}`,
  origin: "composer",
  ...extra,
});

const chat = (id: number, ref: string) => gallerySet(id, { origin: "chat", originRef: ref });

test("runs in a row from one thread fold under it, and the rest share a grid", () => {
  const folds = foldRuns([
    chat(1, "c1"),
    chat(2, "c1"),
    gallerySet(3),
    chat(4, "c2"),
    gallerySet(5, { origin: "dream" }),
    chat(6, "c1"),
  ]);
  expect(folds.map((fold) => [fold.thread, fold.runs.map((run) => run.id).join("")])).toEqual([
    ["chat:c1", "12"],
    [undefined, "3456"],
  ]);
});
