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
