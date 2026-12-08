import type { Profile } from "studio-web";
import { expect, test } from "vitest";

import { emptyDraft } from "./draft";
import { submitLabel } from "./submit";

const profile = { cloud: false, defaults: { n: 2 } } as unknown as Profile;

test("Generate names Images when the count, chosen or the model's, makes several", () => {
  const draft = emptyDraft("image");
  expect(submitLabel(draft, profile, false)).toBe("Generate Images");
  expect(submitLabel({ ...draft, settings: { n: 1 } }, profile, false)).toBe("Generate Image");
  expect(submitLabel({ ...draft, settings: { n: 3 } }, undefined, false)).toBe("Generate Images");
  expect(submitLabel(draft, undefined, false)).toBe("Generate Image");
});
