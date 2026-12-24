import { expect, test } from "vitest";

import { civitaiLink, civitaiPage, civitaiVersion } from "./civitai-link";

test("Civitai links open what they name, on either of its sites", () => {
  expect(civitaiLink("https://civitai.com/models/12/a-name?modelVersionId=34")).toEqual({
    model: 12,
    version: 34,
  });
  expect(civitaiLink("https://civitai.red/models/12")).toEqual({ model: 12 });
  expect(civitaiLink("https://civitai.com/model-versions/34")).toEqual({ version: 34 });
  expect(civitaiLink("https://civitai.com/api/download/models/34?type=Model")).toEqual({
    version: 34,
  });
  expect(civitaiLink(" https://www.civitai.com/images/56 ")).toEqual({ media: 56 });
  expect(civitaiLink("https://civitai.com/user/robin/models")).toEqual({ creator: "robin" });
  expect(civitaiLink("https://civitai.com/tag/red%20fox")).toEqual({ tag: "red fox" });
});

test("Search words and other sites' links aren't Civitai links", () => {
  expect(civitaiLink("red fox")).toBeUndefined();
  expect(civitaiLink("https://civitai.com/models")).toBeUndefined();
  expect(civitaiLink("https://image.civitai.com/key/uuid/original=true/uuid.png")).toBeUndefined();
  expect(civitaiLink("https://example.com/models/12")).toBeUndefined();
});

test("A model opens on the version asked for, else the newest this Studio runs outside early access", () => {
  const versions = [
    { id: 4, baseModel: "Pony", earlyAccess: true },
    { id: 3, baseModel: "Flux" },
    { id: 2, baseModel: "Pony" },
  ];
  const pony = (base: string) => (base === "Pony" ? ["a model"] : []);
  expect(civitaiVersion(versions, pony)?.id).toBe(2);
  expect(civitaiVersion(versions, pony, 4)?.id).toBe(4);
  expect(civitaiVersion(versions, () => [])?.id).toBe(3);
  expect(civitaiVersion(versions.slice(0, 1), pony)?.id).toBe(4);
});

test("An item rated R or above opens on the site that shows it", () => {
  expect(civitaiPage("https://civitai.com/images/9", false)).toBe("https://civitai.com/images/9");
  expect(civitaiPage("https://civitai.com/images/9", true)).toBe("https://civitai.red/images/9");
});
