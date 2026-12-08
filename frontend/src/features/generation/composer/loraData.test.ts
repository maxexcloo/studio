import { expect, test } from "vitest";

import { loraListModel } from "./loraData";

test("Library lists LoRAs through any local image model, a ready one first", () => {
  const cold = {
    cloud: false,
    group: "Loads on Use",
    id: "flux-3-image-klein-iq8r",
    kind: "image" as const,
  };
  // Live had every image model cold, and the list asked through none.
  expect(loraListModel([cold])).toBe("flux-3-image-klein-iq8r");
  expect(
    loraListModel([
      { cloud: true, group: "Cloud", id: "grok-imagine-image", kind: "image" },
      cold,
      { cloud: false, group: "Ready", id: "krea-2-turbo-iq8r", kind: "image" },
    ]),
  ).toBe("krea-2-turbo-iq8r");
  expect(loraListModel([{ ...cold, group: "Unavailable" }])).toBeUndefined();
});
