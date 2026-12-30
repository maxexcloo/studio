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

test("a call opens Taste", () => {
  expect(links("taste", { likes: { text: "", refs: [] } })).toEqual([
    { label: "Taste", href: "/dream-settings/taste" },
  ]);
});

test("taste preferences read without raw field keys", () => {
  const taste = info(
    "taste",
    {},
    {
      preferences: {
        likes: {
          text: "warm harbour light",
          refs: [
            { kind: "models", id: "flux-2" },
            { kind: "words", id: "film grain", always: true },
          ],
        },
        dislikes: {
          text: "",
          refs: [{ kind: "loras", id: "glow", never: true }],
        },
        areas: ["dream", "chats"],
      },
    },
  );
  expect(taste.badge).toBe("3 Likes · 1 Avoid");
  expect(taste.lines).toContainEqual(["Likes", "Flux 2, film grain (Always), warm harbour light"]);
  expect(taste.lines).toContainEqual(["Avoids", "Soft Glow (Never)"]);
  expect(taste.lines).toContainEqual(["Applies To", "Dream, Chats"]);
});
