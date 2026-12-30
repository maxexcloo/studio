// The features' folders and front doors (`scripts/parts.ts`), which `studio/feature-parts` reads.
import { expect, test } from "vitest";

import { inward, PARTS } from "../scripts/parts.ts";

const sources = Object.entries(
  import.meta.glob<string>(["./features/**/*.{ts,tsx}", "./data/plugins/*.ts"], {
    eager: true,
    query: "?raw",
    import: "default",
  }),
);
const divided = Object.entries(PARTS);

test("every folder of a divided feature has its place, and every place its folder", () => {
  for (const [feature, parts] of divided) {
    const held = new Set(
      sources.flatMap(([path]) => {
        const [, name, folder] = /^\.\/features\/([^/]+)\/(?:([^/]+)\/)?[^/]+$/.exec(path) ?? [];
        return name === feature ? [folder ?? "."] : [];
      }),
    );
    expect(Object.keys(parts).toSorted(), feature).toEqual([...held].toSorted());
  }
});

test("a front door opens only what another feature or the plugin catalogue imports", () => {
  const imported = new Set(
    sources.flatMap(([path, text]) =>
      [...text.matchAll(/(?:\bfrom|\bimport\(|\bimport)\s*"(\.[^"]+)"/g)].flatMap((m) => {
        const to = new URL(m[1]!, `file:///${path}`).pathname.replace(/\.tsx?$/, "");
        return to.split("/")[2] === path.split("/")[2] ? [] : [to];
      }),
    ),
  );
  const shut = divided.flatMap(([feature, parts]) =>
    Object.entries(parts).flatMap(([folder, { open }]) =>
      open
        .map((module) => `/features/${feature}/${folder === "." ? "" : `${folder}/`}${module}`)
        .filter((path) => !imported.has(path)),
    ),
  );
  expect(shut).toEqual([]);
});

test("a folder imports one way, and another feature only what is open", () => {
  const of = (from: string, to: string) =>
    !inward(`/repo/src/features/${from}`, `/repo/src/features/${to}`);
  expect(of("composer/submit/submit.ts", "composer/draft/draft")).toBe(true);
  expect(of("composer/draft/draft.ts", "composer/submit/submit")).toBe(false);
  expect(of("composer/dock.tsx", "composer/submit/submit")).toBe(true);
  expect(of("composer/submit/submit.ts", "composer/dock")).toBe(false);
  expect(of("chat/tool.tsx", "composer/draft/draft")).toBe(true);
  expect(of("chat/tool.tsx", "composer/draft/saved-draft")).toBe(false);
  expect(of("composer/unlisted/part.ts", "composer/draft/draft")).toBe(false);
});
