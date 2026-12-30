import { expect, test, vi } from "vitest";

import type { DreamCard } from "../../../api/types.gen";

vi.mock("../../../queries/account/events", () => ({ onEvent: () => {} }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("window", { addEventListener() {} });

test("a kind's count is never under its Morning Picks, nor adds them to it", async () => {
  const { withPicks } = await import("./state");
  const picks = ["image", "image", "video"].map((kind, id) => ({ id, kind }) as DreamCard);
  expect(withPicks(0, picks, "image")).toBe(2);
  expect(withPicks(0, picks, "video")).toBe(1);
  expect(withPicks(0, picks, "")).toBe(3);
  expect(withPicks(24, picks, "image")).toBe(24);
  expect(withPicks(0, [], "image")).toBe(0);
});
