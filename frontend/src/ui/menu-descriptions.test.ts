import { expect, test } from "vitest";

const sources = import.meta.glob<string>("../**/*.{ts,tsx}", {
  eager: true,
  query: "?raw",
  import: "default",
});

// A menu row's or option's description as written: the literals of a `description`, of a shared
// `ABOUT` table and of an `about.ts`.
const WRITTEN = /\bdescription[:=][\s\S]*?(?:,\n|;\n|\}\n)|\bABOUT\w*[^=\n]*= \{[\s\S]*?\};/g;

test("a menu description fits one short line", () => {
  const long = Object.entries(sources)
    .filter(([path]) => !path.includes(".test.") && !path.endsWith(".gen.ts"))
    .flatMap(([path, text]) =>
      (path.endsWith("/about.ts") ? [text] : (text.match(WRITTEN) ?? []))
        .flatMap((part) => [...part.matchAll(/"([^"\n]*)"/g)])
        .filter((m) => m[1]!.length > 32)
        .map((m) => `${path}: ${m[1]}`),
    );
  expect(long).toEqual([]);
});
