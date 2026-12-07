import { expect, test } from "vitest";

import { videoLengths } from "./videoLengths";

test("Length offers the clips a model makes within its card's range", () => {
  expect(videoLengths({ fps: 16, frameStep: 4, maxFrames: 161, minFrames: 17 })).toEqual([
    1.0625, 2.0625, 3.0625, 5.0625, 8.0625, 10.0625,
  ]);
  expect(videoLengths()).toEqual([2, 3, 5, 8, 10, 15]);
});
