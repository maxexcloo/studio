import { expect, test } from "vitest";

import { linkedModel } from "./model-link";

const fleet = [
  { name: "gum-1card", model: "/models/gum.safetensors" },
  { name: "gum", model: "/models/gum.safetensors" },
  { name: "wattle-fast", model: "/models/wattle.v2.safetensors" },
];

test("a model's link opens it, though an unlisted one shares its file", () => {
  expect(linkedModel("gum", [{ id: "wattle-fast" }, { id: "gum" }], fleet)?.id).toBe("gum");
});

test("a model's own ID comes before another's file", () => {
  expect(linkedModel("gum", [{ id: "gum-1card" }, { id: "gum" }], fleet)?.id).toBe("gum");
});

test("a file's link opens the listed model that serves it", () => {
  expect(linkedModel("wattle.v2", [{ id: "gum" }, { id: "wattle-fast" }], fleet)?.id).toBe(
    "wattle-fast",
  );
  const shared = fleet.map((e) => ({ ...e, model: "/models/shared.safetensors" }));
  expect(linkedModel("shared", [{ id: "gum" }], shared)?.id).toBe("gum");
  expect(linkedModel("banksia", [{ id: "gum" }], fleet)).toBeUndefined();
});
