import { expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
const { distinctFamilies } = await import("./models");

const model = (family: string | undefined, familyName: string | undefined, kind: string) => ({
  capabilities: { kind },
  family,
  familyName,
});

test("Families that share a name say what they make, and the rest stay plain", () => {
  const names = distinctFamilies([
    model("minimax_h3", "MiniMax H3", "video"),
    model("minimax_h3", "MiniMax H3", "video"),
    model("minimax_h3_image", "MiniMax H3", "image"),
    model("flux2", "Flux 2", "image"),
    model("unnamed", undefined, "image"),
    model("moss", "MOSS", "audio"),
    model(undefined, undefined, "image"),
  ]);
  expect([...names]).toEqual([
    ["minimax_h3", "MiniMax H3 (Videos)"],
    ["minimax_h3_image", "MiniMax H3 (Images)"],
    ["flux2", "Flux 2"],
    ["unnamed", "unnamed"],
  ]);
});
