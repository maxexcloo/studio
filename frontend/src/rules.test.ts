// The Owner's Rules in DESIGN.md that the source can be asked about.
import { readFileSync } from "node:fs";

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
    [...text.matchAll(/["'`>][^"'`<>\n]*\b(Queued|Cancelled|Not Set)\b[^"'`<>\n]*["'`<]/g)].map(
      (m) => `${path}: ${m[0]}`,
    ),
  );
  expect(off).toEqual([]);
});

test("Settings' and Administration's sections go A–Z within each group and the rest", () => {
  const [, text] = sources.find(([path]) => path === "./features/settings/sections.ts") ?? [];
  // Each list (Settings, Administration, Dream) on its own.
  const listed = (text ?? "")
    .split("export const ")
    .flatMap((list, i) =>
      [...list.matchAll(/title: "([^"]+)",\s+group: "([^"]*)",(?:\s+(apart): true)?/g)].map((m) => [
        m[0],
        m[1],
        `${i} ${m[2]} ${m[3] ?? ""}`,
      ]),
    );
  expect(listed.length).toBeGreaterThan(10);
  for (const group of new Set(listed.map((m) => m[2]))) {
    const titles = listed.filter((m) => m[2] === group).map((m) => m[1]!);
    expect(titles, group).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
  }
  // No two entries of a list share a name.
  for (const list of new Set(listed.map((m) => m[2]!.split(" ")[0])))
    expect(new Set(listed.filter((m) => m[2]!.startsWith(`${list} `)).map((m) => m[1])).size).toBe(
      listed.filter((m) => m[2]!.startsWith(`${list} `)).length,
    );
});

test("motion.ts times its animations by the theme's durations", () => {
  const css = readFileSync(new URL("./theme/tokens.css", import.meta.url), "utf8");
  const [, motion] = sources.find(([path]) => path === "./theme/motion.ts")!;
  for (const [name, token] of [
    ["FAST", "fast"],
    ["BASE", "base"],
    ["OPEN", "open"],
    ["SETTLE", "settle"],
  ]) {
    const ms = css.match(new RegExp(`--duration-${token}: (\\d+)ms`))![1];
    expect(motion, name).toMatch(new RegExp(`${name} = ${ms}\\b`));
  }
  // Every other time is one of those.
  expect(motion.match(/duration: \d+/g)).toEqual(["duration: 280"]);
});

test("every preset's text reads at WCAG AA on the page and on a filled control", () => {
  const css = readFileSync(new URL("./theme/presets.css", import.meta.url), "utf8");
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const luminance = (hex: string | number[]) =>
    (typeof hex === "string" ? rgb(hex) : hex)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a: string | number[], b: string | number[]) => {
    const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (light + 0.05) / (dark + 0.05);
  };
  const blocks = [...css.matchAll(/\[data-preset="(\w+)"\](\[data-theme="dark"\])? \{([^}]+)\}/g)];
  expect(blocks).toHaveLength(8);
  for (const [, preset, dark, body] of blocks) {
    const of = (name: string) => body.match(new RegExp(`--${name}: (#\\w{6})`))![1];
    // A default fill, as presets.css mixes it: two steps of ink into the page.
    const step = dark ? 0.18 : 0.12;
    const fill = rgb(of("page")).map((c, i) => c + (rgb(of("foreground"))[i] - c) * step);
    for (const name of ["muted", "danger", "success", "warning"])
      for (const [on, surface] of [
        ["page", of("page")],
        ["fill", fill],
      ] as const)
        expect(
          contrast(of(name), surface),
          `${preset} ${dark ? "dark" : "light"} ${name} on ${on}`,
        ).toBeGreaterThanOrEqual(4.5);
    expect(contrast(of("brand-foreground"), of("preset-brand")), preset).toBeGreaterThanOrEqual(
      4.5,
    );
  }
});
