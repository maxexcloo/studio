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

test("no two features import each other", () => {
  // The lint rule `studio/feature-layers` keeps them in one order; this holds whatever that order is.
  const pairs = new Set(
    sources.flatMap(([path, text]) => {
      const [, from] = /^\.\/features\/([^/]+)\//.exec(path) ?? [];
      if (!from) return [];
      return [...text.matchAll(/(?:\bfrom|\bimport\(|\bimport)\s*"(\.[^"]+)"/g)].flatMap((m) => {
        const [, to] =
          /^\/features\/([^/]+)\//.exec(new URL(m[1]!, `file:///${path}`).pathname) ?? [];
        return to && to !== from ? [`${from} > ${to}`] : [];
      });
    }),
  );
  expect(pairs.size).toBeGreaterThan(50);
  expect([...pairs].filter((p) => pairs.has(p.split(" > ").reverse().join(" > ")))).toEqual([]);
});

test("motion.ts times its animations by the theme's durations", () => {
  const css = readFileSync(new URL("./theme/tokens.css", import.meta.url), "utf8");
  const [, motion] = sources.find(([path]) => path === "./lib/screen/motion.ts")!;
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

test("every preset's text and controls read at WCAG AA, whatever the accent", () => {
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
  const accents = [...css.matchAll(/--brand-(?!foreground)\w+: (#\w{6})/g)].map((m) => m[1]!);
  expect(accents).toHaveLength(9);
  const tint = Number(css.match(/--selected: color-mix\(in srgb, var\(--brand\) (\d+)%/)![1]) / 100;
  // `--accent` as presets.css makes it: the brand held to a lightness in OKLCH, clipped to sRGB.
  const bound = {
    light: Number(css.match(/--accent: oklch\(from var\(--brand\) min\(l, ([\d.]+)\) c h\)/)![1]),
    dark: Number(css.match(/--accent: oklch\(from var\(--brand\) max\(l, ([\d.]+)\) c h\)/)![1]),
  };
  const accent = (hex: string, scheme: "light" | "dark") => {
    const by = (m: number[][], v: number[]) =>
      m.map((row) => row.reduce((sum, n, i) => sum + n * v[i]!, 0));
    const linear = rgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const lms = by(
      [
        [0.4122214708, 0.5363325363, 0.0514459929],
        [0.2119034982, 0.6806995451, 0.1073969566],
        [0.0883024619, 0.2817188376, 0.6299787005],
      ],
      linear,
    ).map(Math.cbrt);
    const l = by([[0.2104542553, 0.793617785, -0.0040720468]], lms)[0]!;
    // Lightness adds the same to each cone's root.
    const moved = scheme === "light" ? Math.min(l, bound.light) : Math.max(l, bound.dark);
    return by(
      [
        [4.0767416621, -3.3077115913, 0.2309699292],
        [-1.2684380046, 2.6097574011, -0.3413193965],
        [-0.0041960863, -0.7034186147, 1.707614701],
      ],
      lms.map((c) => (c + moved - l) ** 3),
    )
      .map((c) => Math.min(1, Math.max(0, c)))
      .map((c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  for (const [, preset, dark, body] of blocks) {
    const of = (name: string) => body.match(new RegExp(`--${name}: (#\\w{6})`))![1];
    // A default fill, as presets.css mixes it: two steps of ink into the page.
    const step = dark ? 0.18 : 0.12;
    const inked = (by: number) =>
      rgb(of("page")).map((c, i) => c + (rgb(of("foreground"))[i] - c) * by);
    const fill = inked(step);
    // In dark a card on a dialog is the lightest, near enough a fill.
    const card = dark ? fill : inked(step / 2);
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
    // What is on or chosen, in the preset's brand and each accent; a dark viewer keeps a light page's.
    const light = blocks.find((b) => b[1] === preset && !b[2])![3]!;
    for (const brand of [
      of("preset-brand"),
      light.match(/--preset-brand: (#\w{6})/)![1]!,
      ...accents,
    ]) {
      const on = accent(brand, dark ? "dark" : "light");
      const name = `${preset} ${dark ? "dark" : "light"} ${brand}`;
      for (const surface of [of("page"), card])
        expect(contrast(on, surface), `${name} control`).toBeGreaterThanOrEqual(3);
      expect(contrast(on, dark ? of("page") : "#ffffff"), `${name} mark`).toBeGreaterThanOrEqual(
        4.5,
      );
      const chosen = rgb(of("page")).map((c, i) => c + (rgb(brand)[i]! - c) * tint);
      expect(contrast(of("foreground"), chosen), `${name} chosen`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("every request goes through the API client, which names the page's account", () => {
  // The service worker and its updates ask for the app's own files, and a stream takes the client's fetch.
  const own = /^\.\/(api\/client|pwa\/(sw|register))\.ts$/;
  const off = sources
    .filter(([path]) => !own.test(path) && !path.includes(".test."))
    .flatMap(([path, text]) =>
      [
        ...text.matchAll(
          /(?<!(?<!\b(?:window|globalThis|self))\.|\w)fetch\(|\b(XMLHttpRequest|EventSource|WebSocket)\(|sendBeacon/g,
        ),
      ].map((m) => `${path}: ${m[0]}`),
    );
  expect(off).toEqual([]);
});
