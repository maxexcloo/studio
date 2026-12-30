import { expect, test } from "vitest";

import type { LibraryEntry } from "../../api/types.gen";
import { matchInstalledLora, matchMetadataLoras, stripLoraTags } from "./browse-prompt";

test("stripLoraTags removes A1111 and LyCORIS tags cleanly for Radiance", () => {
  expect(stripLoraTags("a red fox, <lora:ink_wash:0.8>, snow <lyco:film:0.5>")).toBe(
    "a red fox, snow",
  );
  expect(stripLoraTags("<lora:style:1> misty mountain")).toBe("misty mountain");
  expect(stripLoraTags("plain prompt without tags")).toBe("plain prompt without tags");
});

test("matchInstalledLora resolves installed LoRAs by id, display name or alias", () => {
  const loras = [
    {
      id: "ink_wash_v2",
      name: "Ink Wash",
      installed: true,
      data: { aliases: ["ink_wash_v1"], base: "Flux.2 D", family: "flux2" },
    },
    { id: "not_here", name: "Missing", installed: false, data: {} },
  ] as unknown as LibraryEntry[];

  expect(matchInstalledLora("ink_wash_v2.safetensors", loras)?.id).toBe("ink_wash_v2");
  expect(matchInstalledLora("Ink Wash", loras)?.id).toBe("ink_wash_v2");
  expect(matchInstalledLora("ink_wash_v1", loras)?.id).toBe("ink_wash_v2");
  expect(matchInstalledLora("not_here", loras)).toBeUndefined();

  expect(
    matchMetadataLoras(
      [
        { name: "ink_wash_v1", type: "lora", weight: 0.7 },
        { name: "ink_wash_v2", type: "lora", weight: 0.5 },
        { name: "not_here", type: "lora", weight: 1 },
      ],
      loras,
    ),
  ).toEqual([
    { name: "ink_wash_v2", strength: 0.7, enabled: true, family: "flux2", base: "Flux.2 D" },
  ]);
});
