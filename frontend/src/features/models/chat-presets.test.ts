import { expect, it } from "vitest";

import { presetId, presetLabel, presetName, presetSubtitle } from "./chat-presets";

it("names a preset by whose it is, and reads its name back", () => {
  const own = presetId({ name: "Brief: Helper", model: "one" });
  expect(own).toBe("preset:own:Brief: Helper");
  expect(presetName(own)).toBe("Brief: Helper");
  expect(presetId({ name: "Helper", model: "one", everyone: true })).toBe("preset:everyone:Helper");
  expect(presetName("cloud/one")).toBeUndefined();
});

it("avoids repeating the model name when a preset already includes it", () => {
  expect(presetLabel("DeepSeek Flash · ERP", "DeepSeek Flash")).toBe("DeepSeek Flash · ERP");
  expect(presetLabel("Brief Helper", "DeepSeek Flash")).toBe("Brief Helper · DeepSeek Flash");
  expect(presetSubtitle("DeepSeek Flash · ERP", "DeepSeek Flash")).toBeUndefined();
  expect(presetSubtitle("Brief Helper", "DeepSeek Flash")).toBe("DeepSeek Flash");
});
