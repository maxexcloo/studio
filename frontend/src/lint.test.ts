// Studio's lint rules on imports (`scripts/lint.js`), on every way a file can name another.
import { RuleTester } from "oxlint/plugins-dev";
import { test } from "vitest";

// @ts-expect-error -- the plugin is plain JavaScript, as oxlint loads it.
import plugin from "../scripts/lint.js";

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
  "feature-layers": ["features/gallery/toolbar.tsx", "../../app/pages", "../viewer/viewer"],
  "feature-parts": [
    "features/chat/tool.tsx",
    "../composer/draft/draft",
    "../composer/draft/saved-draft",
  ],
  "plugin-imports": ["features/chat/tool.tsx", "../../lib/link", "../dream/dream"],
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
      [
        "parts.test.ts",
        `import.meta.glob<string>(["./features/**/*.{ts,tsx}", "./data/plugins/*.ts"], ${TEXT});`,
      ],
      ["rules.test.ts", `import.meta.glob<string>("./**/*.{ts,tsx}", ${TEXT});`],
      ["ui/menu-descriptions.test.ts", `import.meta.glob<string>("../**/*.{ts,tsx}", ${TEXT});`],
      ["ui/fold.tsx", 'import.meta.glob(["../**/*.ts", "!../{app,features}/**"]);'],
    ],
    invalid: [
      ["ui/fold.tsx", 'import.meta.glob("../**/*.{ts,tsx}");'],
      ["ui/fold.tsx", 'import.meta.glob("/src/features/dream/*.ts");'],
      ["features/gallery/toolbar.tsx", 'import.meta.glob("../*/viewer.tsx");'],
    ],
  },
  "feature-parts": {
    valid: [["features/chat/tool.tsx", 'import.meta.glob("../composer/draft/draft.*");']],
    invalid: [
      ["features/chat/tool.tsx", 'import.meta.glob("../composer/draft/*.ts");'],
      ["features/chat/tool.tsx", 'import.meta.glob("../*/draft/*.ts");'],
    ],
  },
  "plugin-imports": {
    valid: [["features/chat/tool.tsx", 'import.meta.glob("./*.tsx");']],
    invalid: [["features/chat/tool.tsx", 'import.meta.glob("../*/dream.tsx");']],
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
