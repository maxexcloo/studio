import { expect, test } from "vitest";

import type { MediaModel } from "../../queries/models";
import { automaticEditor, automaticVideo } from "./item-models";

const model = (id: string, family: string, state = "cold", cloud = false) =>
  ({ id, name: id, family, state, cloud, caps: {} }) as MediaModel;

test("an edit prefers a ready editor of the source's family, else the first ready", () => {
  const editors = [
    model("a", "Alpha", "resident"),
    model("b", "Beta"),
    model("c", "Beta", "resident"),
    model("d", "Cloud", "resident", true),
  ];
  expect(automaticEditor(editors, "Beta")?.id).toBe("c");
  expect(automaticEditor(editors, "Gamma")?.id).toBe("a");
  expect(automaticEditor(editors, undefined)?.id).toBe("a");
});

test("a clip continues on its own model while that can run", () => {
  const list = [model("a", "Alpha", "resident"), model("b", "Beta"), model("c", "Beta", "failed")];
  expect(automaticVideo(list, "b")?.id).toBe("b");
  expect(automaticVideo(list, "c")?.id).toBe("a");
  expect(automaticVideo(list, "image-model")?.id).toBe("a");
});
