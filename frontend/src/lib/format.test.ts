import { expect, test } from "vitest";

import { compactDateTime, duration } from "./format";

test("a compact time leaves out the weekday", () => {
  const today = new Date();
  today.setHours(13, 4, 0, 0);
  expect(compactDateTime(today.getTime())).toBe("13:04, Today");
  expect(compactDateTime(new Date(2020, 11, 24, 13, 4).getTime())).toBe("13:04, 24 Dec 2020");
});

test("duration rolls rounded seconds into the next minute", () => {
  expect(duration(0)).toBe("0:00");
  expect(duration(59.4)).toBe("0:59");
  expect(duration(59.6)).toBe("1:00");
  expect(duration(119.6)).toBe("2:00");
});
