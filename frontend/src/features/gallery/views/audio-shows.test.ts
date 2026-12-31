import { expect, test } from "vitest";

import { audioShows } from "./audio-shows";

const none = { all: 0, archived: 0, disliked: 0, imported: 0 };

test("Videos' Audio choice hides only once no audio and no model that makes it are known", () => {
  expect(audioShows(none, 0, true)).toBe(false);
  expect(audioShows(undefined, 0, true)).toBeUndefined();
  expect(audioShows(none, 0, false)).toBeUndefined();
  expect(audioShows(undefined, 1, false)).toBe(true);
  for (const key of ["all", "archived", "disliked", "imported"])
    expect(audioShows({ ...none, [key]: 1 }, 0, true)).toBe(true);
});
