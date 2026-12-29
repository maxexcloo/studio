import { expect, test } from "vitest";

import { compactDateTime, dateTime, duration } from "./format";

test("times from today omit ', Today' and compact times leave out the weekday", () => {
  const today = new Date();
  today.setHours(13, 4, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  expect(dateTime(today.getTime())).toBe("13:04");
  expect(dateTime(yesterday.getTime())).toBe("13:04, Yesterday");
  expect(compactDateTime(today.getTime())).toBe("13:04");
  expect(compactDateTime(yesterday.getTime())).toBe("13:04, Yesterday");
  expect(compactDateTime(new Date(2020, 11, 24, 13, 4).getTime())).toBe("13:04, 24 Dec 2020");
});

test("duration rolls rounded seconds into the next minute", () => {
  expect(duration(0)).toBe("0:00");
  expect(duration(59.4)).toBe("0:59");
  expect(duration(59.6)).toBe("1:00");
  expect(duration(119.6)).toBe("2:00");
});
