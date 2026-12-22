import { expect, test } from "vitest";

import { civitaiLink } from "./civitai-link";

test("Civitai links open what they name, on either of its sites", () => {
  expect(civitaiLink("https://civitai.com/models/12/a-name?modelVersionId=34")).toEqual({
    model: 12,
    version: 34,
  });
  expect(civitaiLink("https://civitai.red/models/12")).toEqual({ model: 12 });
  expect(civitaiLink("https://civitai.com/model-versions/34")).toEqual({ version: 34 });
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
