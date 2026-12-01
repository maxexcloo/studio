import assert from "node:assert/strict";
import test from "node:test";

import { besideFits } from "./mediaFit.ts";

test("a comparison's sides sit side by side when that wastes less room", () => {
  assert.equal(besideFits(832 / 1216, 1.6), true);
  assert.equal(besideFits(1216 / 832, 0.7), false);
});
