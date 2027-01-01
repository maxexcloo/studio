import { expect, test } from "vitest";

import type { ToolReaders } from "../../app/tools/readers";
import cards from "./tool-cards";

const links = (name: keyof typeof cards, value: Record<string, unknown>) =>
  (cards as ToolReaders)[name]!.links!(value, name);

test("a call opens the models it read or listed", () => {
  expect(links("civitai", { id: 42, name: "Harbour Style", type: "LORA", versions: [] })).toEqual([
    { label: "Harbour Style", href: "/browse/civitai/models/42" },
  ]);
  expect(links("civitai", { items: [{ id: 1, name: "A", type: "LORA" }] })).toEqual([
    { label: "A", href: "/browse/civitai/models/1" },
  ]);
});

test("a post reads by how it stands, and opens on Civitai", () => {
  const value = {
    id: 1,
    media: [1, 2],
    state: "draft",
    title: "Dusk",
    url: "https://civitai.com/posts/9/edit",
  };
  expect(links("civitai_post", value)).toEqual([{ label: "Dusk", href: value.url }]);
  const info = (cards as ToolReaders).civitai_post!.info!({
    args: {},
    name: "civitai_post",
    resolve: {} as never,
    value,
  });
  expect(info?.badge).toBe("Draft");
  expect(info?.rows?.[0]?.badges).toEqual(["Draft", "2 Items"]);
});
