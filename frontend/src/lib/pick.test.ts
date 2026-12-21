import { describe, expect, it } from "vitest";

import { pick } from "./pick";

describe("pick", () => {
  it("toggles one, and with a range adds everything from the last press", () => {
    const order = ["a", "b", "c", "d"];
    expect([...pick(["a"], order, "a", undefined, false)]).toEqual([]);
    expect([...pick(["a"], order, "c", "a", true)].sort()).toEqual(["a", "b", "c"]);
    expect([...pick([], order, "b", "d", true)].sort()).toEqual(["b", "c", "d"]);
    expect([...pick([], order, "b", undefined, true)]).toEqual(["b"]);
  });
});
