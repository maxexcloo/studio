// Studio's lint rules on imports (`scripts/lint.js`), on every way a file can name another.
import { RuleTester } from "oxlint/plugins-dev";
import { expect, test } from "vitest";

// @ts-expect-error -- the plugin is plain JavaScript, as oxlint loads it.
import plugin, { upward } from "../scripts/lint.js";

RuleTester.describe = (_, run) => run();
RuleTester.it = test;

const naming = (path: string) => [
  `import { a } from "${path}";`,
  `import type { A } from "${path}";`,
  `import "${path}";`,
  `export { a } from "${path}";`,
  `export * from "${path}";`,
  `void import("${path}");`,
  `void import(\`${path}\`);`,
  `void import(\`${path}-\${1}\`);`,
  `type A = import("${path}").A;`,
  `type A = typeof import("${path}");`,
  `vi.mock("${path}", () => ({}));`,
  `vi.mock(import("${path}"));`,
  `vi.doMock(\`${path}\`);`,
  `void vi.importActual("${path}");`,
  `import.meta.glob("${path}.ts");`,
  `import.meta.glob(["./*.ts", "${path}.ts"], { eager: true });`,
];

/** A file under `src`, one it may name and one it may not. */
const cases = {
  "feature-layers": ["features/gallery/toolbar.tsx", "../../app/pages/pages", "../viewer/viewer"],
  "feature-parts": [
    "features/chat/chat.tsx",
    "../composer/draft/draft",
    "../composer/draft/saved-draft",
  ],
  "plugin-imports": ["features/chat/chat.tsx", "../../lib/history/link", "../dream/dream"],
};

for (const [rule, [from, may, not]] of Object.entries(cases)) {
  const named = (path: string) =>
    naming(path).map((code) => ({
      name: `${rule}: ${code}`,
      code,
      filename: `/studio/frontend/src/${from}`,
      languageOptions: { sourceType: "module" as const, parserOptions: { lang: "ts" as const } },
    }));
  new RuleTester().run(rule, plugin.rules[rule], {
    // One a template literal fills in may be any module, which a front door can't open.
    valid: named(may!).filter(({ code }) => rule !== "feature-parts" || !code.includes("${")),
    invalid: named(not!).map((c) => ({ ...c, errors: 1 })),
  });
}

// A glob names the files it matches, so these are held to the real ones.
const TEXT = '{ eager: true, query: "?raw", import: "default" }';
const globs: Record<string, { valid: string[][]; invalid: string[][] }> = {
  "feature-layers": {
    valid: [
      // The tests that read every file's source.
      ["parts.test.ts", `import.meta.glob<string>(["./**/*.{ts,tsx}", "../test/*.ts"], ${TEXT});`],
      ["rules.test.ts", `import.meta.glob<string>("./**/*.{ts,tsx}", ${TEXT});`],
      [
        "ui/menus/menu-descriptions.test.ts",
        `import.meta.glob<string>("../../**/*.{ts,tsx}", ${TEXT});`,
      ],
      ["ui/rows/fold.tsx", 'import.meta.glob(["../../{lib,ui}/**/*.ts", "!../menus/**"]);'],
    ],
    invalid: [
      ["ui/rows/fold.tsx", 'import.meta.glob("../../**/*.{ts,tsx}");'],
      ["ui/rows/fold.tsx", 'import.meta.glob("/src/features/dream/*.ts");'],
      ["features/gallery/toolbar.tsx", 'import.meta.glob("../*/viewer.tsx");'],
    ],
  },
  "feature-parts": {
    valid: [
      ["features/chat/chat.tsx", 'import.meta.glob("../composer/draft/draft.*");'],
      ["features/chat/chat.tsx", 'import.meta.glob("../../ui/fields/switch.*");'],
    ],
    invalid: [
      ["features/chat/chat.tsx", 'import.meta.glob("../composer/draft/*.ts");'],
      ["features/chat/chat.tsx", 'import.meta.glob("../*/draft/*.ts");'],
    ],
  },
  "plugin-imports": {
    valid: [["features/chat/chat.tsx", 'import.meta.glob("./*.tsx");']],
    invalid: [["features/chat/chat.tsx", 'import.meta.glob("../*/dream.tsx");']],
  },
};
for (const [rule, { valid, invalid }] of Object.entries(globs)) {
  const at = ([from, code]: string[]) => ({
    name: `${rule}: ${from}: ${code}`,
    code: code!,
    filename: `${import.meta.dirname}/${from}`,
    languageOptions: { sourceType: "module" as const, parserOptions: { lang: "ts" as const } },
  });
  new RuleTester().run(rule, plugin.rules[rule], {
    valid: valid.map(at),
    invalid: invalid.map((c) => ({ ...at(c), errors: 1 })),
  });
}

test("what sits beneath the features imports one way", () => {
  const of = (from: string, to: string, root = "/repo") =>
    !upward(`${root}/frontend/src/${from}`, `${root}/frontend/src/${to}`);
  expect(of("ui/rows/fold.tsx", "lib/screen/motion")).toBe(true);
  expect(of("ui/rows/fold.tsx", "queries/client/client")).toBe(false);
  expect(of("ui/rows/fold.tsx", "api/media")).toBe(false);
  expect(of("lib/history/link.ts", "ui/notices/toast")).toBe(false);
  expect(of("data/changes/sync.ts", "queries/client/client")).toBe(false);
  expect(of("queries/client/client.ts", "data/changes/sync")).toBe(true);
  expect(of("queries/client/client.ts", "app/pages/pages")).toBe(false);
  expect(of("app/pages/pages.ts", "queries/client/client")).toBe(true);
  expect(of("app/pages/pages.ts", "features/dream/dream")).toBe(false);
  expect(of("features/dream/dream.tsx", "lib/history/link")).toBe(true);
  expect(of("unlisted/part.ts", "lib/history/link")).toBe(false);
  expect(of("main.tsx", "features/shell/app")).toBe(true);
  expect(of("app/pages/pages.ts", "main")).toBe(false);
  // A checkout under a folder named `src` reads the same.
  expect(of("ui/rows/fold.tsx", "lib/screen/motion", "/home/src/studio")).toBe(true);
  expect(of("ui/rows/fold.tsx", "queries/client/client", "/home/src/studio")).toBe(false);
  expect(of("main.tsx", "queries/client/client", "/home/src/studio")).toBe(true);
});

new RuleTester().run("cache-keys", plugin.rules["cache-keys"], {
  valid: [
    ["features/taste/events.ts", "invalidate(client, { queryKey: tasteKeys.all });"],
    ["features/library/files/queries.ts", "use({ queryKey: libraryKeys.fleetSuggestion(path) });"],
    ["features/chat/events.ts", 'queriesUnder(client, ["plugin"]);'],
    ["features/reddit/cache.ts", 'const k = { feeds: ["plugin", "reddit", "feeds"] };'],
    ["features/chat/conversation/cache.ts", 'const k = { all: ["plugin", "chat"] };'],
    ["data/cache/queries.ts", 'const k = { sets: ["sets"] };'],
    ["app/pages/pages.ts", "use({ queryKey: on ? keys.sets : keys.queue });"],
    ["app/pages/pages.ts", 'const KINDS = ["image"]; use({ queryKey: keys.media(KINDS) });'],
    ["app/pages/pages.ts", 'const k = ["a"]; const f = (k) => use({ queryKey: k });'],
    ["app/pages/pages.ts", "const f = () => f(); use({ queryKey: f() });"],
    ["app/pages/pages.ts", 'const [k] = ["a", "b"]; use({ queryKey: k });'],
    ["features/taste/queries.test.ts", 'client.setQueryData(["plugin", "taste"], 1);'],
  ].map(([from, code]) => ({
    name: `cache-keys: ${from}: ${code}`,
    code: code!,
    filename: `/studio/frontend/src/${from}`,
  })),
  invalid: [
    ["features/taste/events.ts", 'invalidate(client, { queryKey: ["plugin", "taste"] });'],
    ["features/compare/events.ts", 'const all = ["plugin", "compare"];'],
    ["features/reddit/queries.ts", 'const k = { feeds: ["plugin", "reddit", "feeds"] };'],
    ["queries/jobs/runs.ts", 'use({ queryKey: ["sets"] });'],
    ["features/chat/results/results.tsx", 'use({ queryKey: ["media-batch", ...ids] as const });'],
    ["app/pages/pages.ts", 'client.setQueryData(["queue"], next);'],
    ["app/pages/pages.ts", 'use({ queryKey: on ? keys.x : (["sets"] as const) });'],
    ["app/pages/pages.ts", 'use({ queryKey: on ? ["sets"] : keys.x });'],
    ["app/pages/pages.ts", 'const k = ["queue"]; use({ queryKey: k }); client.getQueryData(k);'],
    ["app/pages/pages.ts", 'const queryKey = ["queue"]; const f = () => use({ queryKey });'],
    ["app/pages/pages.ts", 'const k = (n: string) => ["admin", n]; use({ queryKey: k("a") });'],
    ["app/pages/pages.ts", 'function k() { return ["admin"]; } use({ queryKey: k() });'],
    ["features/shell/cache.ts", 'use({ queryKey: ["queue"] });'],
    ["features/library/cache.ts", 'const k = { all: ["plugin", "library"] };'],
    ["features/civitai/queries.ts", 'use({ queryKey: [...civitaiKeys.all, "media"] });'],
    ["queries/jobs/job-batch.ts", "use({ queryKey: [...keys.jobBatches, ...ids] });"],
    [
      "features/library/files/source-search.tsx",
      "use({ queryKey: [...civitaiKeys.models(q), 1] });",
    ],
  ].map(([from, code]) => ({
    name: `cache-keys: ${from}: ${code}`,
    code: code!,
    filename: `/studio/frontend/src/${from}`,
    languageOptions: { sourceType: "module" as const, parserOptions: { lang: "ts" as const } },
    errors: 1,
  })),
});
