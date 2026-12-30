import { describe, expect, it } from "vitest";

import { pick, unfinished } from "./pick";

describe("pick", () => {
  it("toggles one, and with a range adds everything from the last press", () => {
    const order = ["a", "b", "c", "d"];
    expect([...pick(["a"], order, "a", undefined, false)]).toEqual([]);
    expect([...pick(["a"], order, "c", "a", true)].sort()).toEqual(["a", "b", "c"]);
    expect([...pick([], order, "b", "d", true)].sort()).toEqual(["b", "c", "d"]);
    expect([...pick([], order, "b", undefined, true)]).toEqual(["b"]);
  });

  it("takes only what a finished action did out of the selection as it is by then", () => {
    expect(unfinished(["a", "b", "c"], ["a", "b"], ["b"])).toEqual(new Set(["b", "c"]));
    expect(unfinished(["a", "b"], ["a", "b"], [])).toBeUndefined();
    // Failures stay out of a selection that ended, or that dropped them, meanwhile.
    expect(unfinished(undefined, ["a", "b"], ["b"])).toBeUndefined();
    expect(unfinished(["c"], ["a", "b"], ["b"])).toEqual(new Set(["c"]));
  });
});
