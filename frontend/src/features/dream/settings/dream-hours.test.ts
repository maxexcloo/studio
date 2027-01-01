import { expect, test } from "vitest";

import { outcome } from "./dream-hours";

const made = { accounts: 1, images: 43, known: true, upkeep: false, videos: 1 };

test("Hours says Dream is paused only while an administrator's pause holds", () => {
  expect(outcome(undefined, false)).toBe("");
  expect(outcome({ ...made, accounts: 0 }, false)).toBe("No account has Dream on.");
  expect(outcome({ ...made, accounts: 0 }, true)).toBe("Paused for everyone.");
  expect(outcome(made, true)).toBe("Paused for everyone.");
  expect(outcome(made, false)).toBe("About 45 images and 1 video a day.");
  expect(outcome({ ...made, known: false }, false)).toBe(
    "An estimate shows once Dream has made more.",
  );
});
