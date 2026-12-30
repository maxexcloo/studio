import { expect, test } from "vitest";

const sources = import.meta.glob<string>("../../**/*.{ts,tsx}", {
  eager: true,
  query: "?raw",
  import: "default",
});

// A menu row's or option's description as written: the literals of a `description`, of a shared
// `ABOUT` table and of an `about.ts`.
const WRITTEN = /\bdescription[:=][\s\S]*?(?:,\n|;\n|\}\n)|\bABOUT\w*[^=\n]*= \{[\s\S]*?\};/g;
// One passed on by name (`description,`) is written elsewhere in its file, in a table of rows.
const PASSED = /^\s*description,$|[{,] description[,}]| description \}/m;
const TABLE = /\bconst \w+ = \[\n[\s\S]*?\n\] as const;/g;

test("a menu description fits one short line", () => {
  const long = Object.entries(sources)
    .filter(([path]) => !path.includes(".test.") && !path.endsWith(".gen.ts"))
    .flatMap(([path, text]) =>
      (path.endsWith("/about.ts")
        ? [text]
        : [...(text.match(WRITTEN) ?? []), ...(PASSED.test(text) ? (text.match(TABLE) ?? []) : [])]
      )
        .flatMap((part) => [...part.matchAll(/"([^"\n]*)"/g)])
        .filter((m) => m[1]!.length > 32)
        .map((m) => `${path}: ${m[1]}`),
    );
  expect(long).toEqual([]);
});

test("a menu row's label has the same icon everywhere", () => {
  const icons = new Map<string, Set<string>>();
  for (const [path, text] of Object.entries(sources))
    if (!path.includes(".test."))
      for (const [, label, icon] of text.matchAll(
        /\blabel: "([^"]+)",[^{}]*?\bicon: (?:<Icon of=\{|icon\()(\w+)/g,
      ))
        icons.set(label!, (icons.get(label!) ?? new Set()).add(icon!));
  expect(icons.size).toBeGreaterThan(80);
  expect([...icons].filter(([, of]) => of.size > 1).map(([l, of]) => [l, ...of])).toEqual([]);
});
