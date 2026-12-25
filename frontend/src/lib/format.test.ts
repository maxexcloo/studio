import { expect, test } from "vitest";

import { duration } from "./format";

test("duration rolls rounded seconds into the next minute", () => {
  expect(duration(0)).toBe("0:00");
  expect(duration(59.4)).toBe("0:59");
  expect(duration(59.6)).toBe("1:00");
  expect(duration(119.6)).toBe("2:00");
});
