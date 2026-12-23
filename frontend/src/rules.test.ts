// The Owner's Rules in DESIGN.md that the source can be asked about.
import { expect, test } from "vitest";

const sources = Object.entries(
  import.meta.glob<string>("./**/*.{ts,tsx}", { eager: true, query: "?raw", import: "default" }),
);
const SMALL = /^(a|an|and|as|at|but|by|for|in|of|on|or|the|to|via)$/;

test("a written label is Title Case, without a full stop", () => {
  const off = sources.flatMap(([path, text]) =>
    [...text.matchAll(/\blabel="([^"{}]+)"/g)]
      .map((m) => m[1]!)
      // `studio-agent` is the service's own name.
      .filter((label) => label !== "studio-agent")
      .filter(
        (label) =>
          /[.!?]$/.test(label) ||
          label.split(/\s+/).some((word, i) => /^[a-z]/.test(word) && !(i > 0 && SMALL.test(word))),
      )
      .map((label) => `${path}: ${label}`),
  );
  expect(off).toEqual([]);
});

test("a job waits and is stopped, and nothing reads Not Set", () => {
  const off = sources.flatMap(([path, text]) =>
    [
      ...text.matchAll(/["'`>][^"'`<>\n]*\b(Queued|Cancelled|Not Set)\b(?! Up)[^"'`<>\n]*["'`<]/g),
    ].map((m) => `${path}: ${m[0]}`),
  );
  expect(off).toEqual([]);
});

test("Settings' sections go A–Z within You, Admin and the rest", () => {
  const [, text] = sources.find(([path]) => path === "./features/settings/sections.ts") ?? [];
  const listed = [...(text ?? "").matchAll(/title: "([^"]+)",\s+group: "([^"]*)"/g)];
  expect(listed.length).toBeGreaterThan(10);
  for (const group of new Set(listed.map((m) => m[2]))) {
    const titles = listed.filter((m) => m[2] === group).map((m) => m[1]!);
    expect(titles, group).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
  }
});
