import { expect, test } from "vitest";

import { preferred } from "./models.ts";

test("a default model wins over the item's own, which wins over the first", () => {
  const models = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(preferred(models, "c", "b")?.id).toBe("c");
  expect(preferred(models, "gone", "b")?.id).toBe("b");
  expect(preferred(models, "", undefined)?.id).toBe("a");
  expect(preferred([], "a")).toBeUndefined();
});
