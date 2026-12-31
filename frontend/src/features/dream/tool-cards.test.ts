import { expect, test } from "vitest";

import type { ToolReaders } from "../../app/tools/readers";
import cards from "./tool-cards";

const resolve = {
  model: (id: string) => ({ "flux-2": "Flux 2" })[id] ?? id,
  lora: (id: string) => ({ glow: "Soft Glow" })[id] ?? id,
};
const info = (name: keyof typeof cards, args: Record<string, unknown>, value: unknown) =>
  (cards as ToolReaders)[name]!.info!({ name, args, value, resolve })!;
const links = (name: keyof typeof cards, value: Record<string, unknown>) =>
  (cards as ToolReaders)[name]!.links!(value, name);

test("a call opens each project it listed, and Dream or its suggestions", () => {
  expect(links("project", { projects: [{ id: 3, name: "Harbour" }] })).toEqual([
    { label: "Harbour", href: "/dream-settings/projects?project=3" },
  ]);
  expect(links("dream", { cards: [] })).toEqual([{ label: "Open Dream", href: "/dream" }]);
  expect(links("dream", { proposals: [] })).toEqual([
    { label: "Suggestions", href: "/dream-settings/suggestions" },
  ]);
});

test("Dream's status reads cleanly", () => {
  const dream = info(
    "dream",
    { action: "status" },
    {
      paused: false,
      status: "running",
      ready: 9,
      pending: 3,
      counts: { image: { ready: 7, pending: 2 }, video: { ready: 2, pending: 1 } },
      image: { used: 12, limit: 30 },
      video: { used: 3, limit: 10 },
      today: {
        image: { new: 12, comparison: 0, existing: 0 },
        video: { new: 3, comparison: 0, existing: 0 },
      },
    },
  );
  expect(dream.badge).toBe("9 Ready");
  expect(dream.lines).toContainEqual(["Images", "7 Ready · 12 of 30 Today"]);
  expect(dream.lines).toContainEqual(["Videos", "2 Ready · 3 of 10 Today"]);
});

test("a call lists Dream's cards and its discards", () => {
  expect(
    info(
      "dream",
      { action: "cards" },
      {
        cards: [
          {
            id: 5,
            kind: "image",
            prompt: "Fog",
            source: "explore",
            jobs: [{ id: 6, model: "flux-2", modelName: "Flux 2", status: "done" }],
          },
        ],
      },
    ).rows,
  ).toEqual([{ title: "Fog", badges: ["Image", "Flux 2", "Explore"] }]);
  const discards = info(
    "dream",
    { action: "discards" },
    {
      results: [{ key: "k", mediaId: 7, kind: "image", prompt: "Fog", reason: "similar" }],
      nextCursor: "",
    },
  );
  expect(discards.badge).toBe("1 Discard");
  expect(discards.rows).toEqual([{ title: "Fog", badges: ["Image", "Similar"] }]);
});
