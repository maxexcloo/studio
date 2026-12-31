// Studio's folders and front doors (`scripts/parts.ts`), which `studio/feature-parts` reads.
import { expect, test } from "vitest";

import { inward, PARTS, placeOf } from "../scripts/parts.ts";
import { catalogue } from "./data/plugins/catalogue.ts";

const sources = Object.entries(
  import.meta.glob<string>(["./**/*.{ts,tsx}", "../test/*.ts"], {
    eager: true,
    query: "?raw",
    import: "default",
  }),
);
const divided = Object.entries(PARTS);
const areaOf = (path: string) => placeOf(new URL(path, "file:///frontend/src/").pathname).area;

test("every folder of a divided area has its place, and every place its folder", () => {
  for (const [area, parts] of divided) {
    const held = new Set(
      sources.flatMap(([path]) => {
        const [, name, folder] =
          /^\.\/(?:features\/)?([^/]+)\/(?:([^/]+)\/)?[^/]+$/.exec(path) ?? [];
        return name === area ? [folder ?? "."] : [];
      }),
    );
    expect(Object.keys(parts).toSorted(), area).toEqual([...held].toSorted());
  }
});

test("a front door opens only what another area imports", () => {
  const imported = new Set(
    sources.flatMap(([path, text]) =>
      [...text.matchAll(/(?:\bfrom|\bimport\(|\bimport|\bmock\()\s*"(\.[^"]+)"/g)].flatMap((m) => {
        const to = new URL(m[1]!, new URL(path, "file:///frontend/src/")).pathname;
        const { area, folder, module } = placeOf(to);
        return area === areaOf(path) ? [] : [`${area}/${folder}/${module}`];
      }),
    ),
  );
  const shut = divided.flatMap(([area, parts]) =>
    Object.entries(parts).flatMap(([folder, { open }]) =>
      open.map((module) => `${area}/${folder}/${module}`).filter((path) => !imported.has(path)),
    ),
  );
  expect(shut).toEqual([]);
});

test("only a plugin keeps its own cache keys, in one place", () => {
  const homes = sources.flatMap(
    ([path]) => /^\.\/features\/([^/]+)\/(?:[^/]+\/)?cache\.ts$/.exec(path)?.[1] ?? [],
  );
  expect(homes.length).toBeGreaterThan(3);
  expect(homes).toEqual([...new Set(homes)]);
  expect(homes.filter((feature) => !(feature in catalogue))).toEqual([]);
});

test("a folder imports one way, and another area only what is open", () => {
  const at = (path: string) => `/repo/frontend/src/features/${path}`.replace("features/../", "");
  const of = (from: string, to: string) => !inward(at(from), at(to));
  expect(of("composer/submit/submit.ts", "composer/draft/draft")).toBe(true);
  expect(of("composer/draft/draft.ts", "composer/submit/submit")).toBe(false);
  expect(of("composer/dock.tsx", "composer/submit/submit")).toBe(true);
  expect(of("composer/submit/submit.ts", "composer/dock")).toBe(false);
  expect(of("chat/tool.tsx", "composer/draft/draft")).toBe(true);
  expect(of("chat/tool.tsx", "composer/draft/saved-draft")).toBe(false);
  expect(of("composer/unlisted/part.ts", "composer/draft/draft")).toBe(false);
  expect(of("chat/tool.tsx", "../ui/menus/menu")).toBe(true);
  expect(of("chat/tool.tsx", "../ui/menus/menu-scroll")).toBe(false);
  expect(of("../ui/menus/menu.tsx", "../ui/marks/icon")).toBe(true);
  expect(of("../ui/marks/icon.tsx", "../ui/menus/menu")).toBe(false);
});
