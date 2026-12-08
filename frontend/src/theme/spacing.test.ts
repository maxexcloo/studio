// Screens take spacing, radii and icon sizes from the token scale (frontend/AGENTS.md › Spacing &
// Alignment). Files that still hold raw values are listed with their count, which may only fall.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "vitest";

import baseline from "./spacing-baseline.json";

const source = join(import.meta.dirname, "..");
const length = String.raw`-?\d*\.?\d+(?:px|r?em)`;
const hairline = /^-?(?:0(?:px|r?em)?|1px)$/;

// CSS spacing and radius declarations with a literal length other than 0 or a 1px hairline.
const cssDeclaration =
  /(?:^|[;{])\s*(?:padding|margin|gap|row-gap|column-gap|border-radius)[\w-]*\s*:([^;}]+)/gm;
// Mantine spacing, radius and size props, and inline spacing styles, given a number or length.
const props = String.raw`(?:p|px|py|pt|pb|ps|pe|pl|pr|m|mx|my|mt|mb|ms|me|ml|mr|gap|rowGap|columnGap|spacing|radius|size)`;
const tsxProp = new RegExp(String.raw`\s${props}=\{?\s*["'\x60]?(${length}|-?\d*\.?\d+)\b`, "g");
const inlineStyle = new RegExp(
  String.raw`\b(?:padding|margin|gap|rowGap|columnGap|borderRadius)\w*:\s*["'\x60]?(${length}|-?\d*\.?\d+)\b`,
  "g",
);

function rawValues(path: string) {
  const text = readFileSync(path, "utf8");
  if (path.endsWith(".css")) {
    return [...text.matchAll(cssDeclaration)].flatMap(([, value]) =>
      [...value!.matchAll(new RegExp(length, "g"))].filter(([raw]) => !hairline.test(raw)),
    ).length;
  }
  return [...text.matchAll(tsxProp), ...text.matchAll(inlineStyle)].filter(
    ([, raw]) => !hairline.test(raw!),
  ).length;
}

test("screens use the spacing tokens", () => {
  const counts = Object.fromEntries(
    readdirSync(source, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.(css|tsx?)$/.test(path) && !path.endsWith(".test.ts"))
      .filter((path) => !path.startsWith("theme/"))
      .map((path) => [path, rawValues(join(source, path))] as const)
      .filter(([, count]) => count > 0),
  );
  const grown = Object.entries(counts)
    .filter(([path, count]) => count > ((baseline as Record<string, number>)[path] ?? 0))
    .map(([path, count]) => `${path}: ${count}`);
  expect(grown, "raw spacing, radius or size values; use tokens").toEqual([]);
});
