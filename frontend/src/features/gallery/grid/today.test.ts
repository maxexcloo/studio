import { flush } from "solid-js";
import { expect, test, vi } from "vitest";

import { dayLabel } from "../../../lib/values/format";

test("the day follows the clock overnight and when a slept tab shows again", async () => {
  const tab = new EventTarget();
  vi.stubGlobal("document", tab);
  vi.useFakeTimers({ now: new Date(2026, 11, 28, 23, 50) });
  const { today } = await import("./today");
  const made = Date.now();
  expect(today()).toBe(new Date(2026, 11, 28).getTime());
  vi.advanceTimersByTime(20 * 60_000);
  flush();
  expect(today()).toBe(new Date(2026, 11, 29).getTime());
  expect(dayLabel(made)).toBe("Yesterday");
  vi.setSystemTime(new Date(2026, 11, 31, 8));
  tab.dispatchEvent(new Event("visibilitychange"));
  flush();
  expect(today()).toBe(new Date(2026, 11, 31).getTime());
  vi.useRealTimers();
});
