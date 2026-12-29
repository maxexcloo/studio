// The languages code blocks are highlighted in, each read the first time a block names it.
import type { LanguageFn } from "highlight.js";
import type { createLowlight } from "lowlight";
import { createSignal } from "solid-js";

type Grammar = {
  load: () => Promise<{ default: LanguageFn }>;
  /** What else a block calls it. */
  aliases?: string[];
  /** The languages it holds pieces of, as HTML does scripts, which stay plain without theirs. */
  within?: string[];
};
export const GRAMMARS: Record<string, Grammar> = {
  arduino: { load: () => import("highlight.js/lib/languages/arduino"), aliases: ["ino"] },
  bash: { load: () => import("highlight.js/lib/languages/bash"), aliases: ["sh", "zsh"] },
  c: { load: () => import("highlight.js/lib/languages/c"), aliases: ["h"] },
  cpp: {
    load: () => import("highlight.js/lib/languages/cpp"),
    aliases: ["cc", "c++", "h++", "hpp", "hh", "hxx", "cxx"],
  },
  csharp: { load: () => import("highlight.js/lib/languages/csharp"), aliases: ["cs", "c#"] },
  css: { load: () => import("highlight.js/lib/languages/css") },
  diff: { load: () => import("highlight.js/lib/languages/diff"), aliases: ["patch"] },
  go: { load: () => import("highlight.js/lib/languages/go"), aliases: ["golang"] },
  graphql: { load: () => import("highlight.js/lib/languages/graphql"), aliases: ["gql"] },
  ini: { load: () => import("highlight.js/lib/languages/ini"), aliases: ["toml"] },
  java: { load: () => import("highlight.js/lib/languages/java"), aliases: ["jsp"] },
  javascript: {
    load: () => import("highlight.js/lib/languages/javascript"),
    aliases: ["js", "jsx", "mjs", "cjs"],
    within: ["css", "graphql", "xml"],
  },
  json: { load: () => import("highlight.js/lib/languages/json"), aliases: ["jsonc", "json5"] },
  kotlin: { load: () => import("highlight.js/lib/languages/kotlin"), aliases: ["kt", "kts"] },
  less: { load: () => import("highlight.js/lib/languages/less") },
  lua: { load: () => import("highlight.js/lib/languages/lua"), aliases: ["pluto"] },
  makefile: {
    load: () => import("highlight.js/lib/languages/makefile"),
    aliases: ["mk", "mak", "make"],
  },
  markdown: {
    load: () => import("highlight.js/lib/languages/markdown"),
    aliases: ["md", "mkdown", "mkd"],
    within: ["xml"],
  },
  objectivec: {
    load: () => import("highlight.js/lib/languages/objectivec"),
    aliases: ["mm", "objc", "obj-c", "obj-c++", "objective-c++"],
  },
  perl: { load: () => import("highlight.js/lib/languages/perl"), aliases: ["pl", "pm"] },
  php: { load: () => import("highlight.js/lib/languages/php") },
  "php-template": {
    load: () => import("highlight.js/lib/languages/php-template"),
    within: ["php", "xml"],
  },
  plaintext: {
    load: () => import("highlight.js/lib/languages/plaintext"),
    aliases: ["text", "txt"],
  },
  python: {
    load: () => import("highlight.js/lib/languages/python"),
    aliases: ["py", "gyp", "ipython"],
  },
  "python-repl": {
    load: () => import("highlight.js/lib/languages/python-repl"),
    aliases: ["pycon"],
    within: ["python"],
  },
  r: { load: () => import("highlight.js/lib/languages/r") },
  ruby: {
    load: () => import("highlight.js/lib/languages/ruby"),
    aliases: ["rb", "gemspec", "podspec", "thor", "irb"],
  },
  rust: { load: () => import("highlight.js/lib/languages/rust"), aliases: ["rs"] },
  scss: { load: () => import("highlight.js/lib/languages/scss") },
  shell: {
    load: () => import("highlight.js/lib/languages/shell"),
    aliases: ["console", "shellsession"],
    within: ["bash"],
  },
  sql: { load: () => import("highlight.js/lib/languages/sql") },
  swift: { load: () => import("highlight.js/lib/languages/swift") },
  typescript: {
    load: () => import("highlight.js/lib/languages/typescript"),
    aliases: ["ts", "tsx", "mts", "cts"],
    within: ["css", "graphql", "xml"],
  },
  vbnet: { load: () => import("highlight.js/lib/languages/vbnet"), aliases: ["vb"] },
  wasm: { load: () => import("highlight.js/lib/languages/wasm") },
  xml: {
    load: () => import("highlight.js/lib/languages/xml"),
    aliases: "html xhtml rss atom xjb xsd xsl plist wsf svg".split(" "),
    within: ["css", "javascript"],
  },
  yaml: {
    load: () => import("highlight.js/lib/languages/yaml"),
    aliases: ["yml"],
    within: ["ruby"],
  },
};

const names = new Map(
  Object.entries(GRAMMARS).flatMap(([name, { aliases = [] }]) =>
    [name, ...aliases].map((alias) => [alias, name] as const),
  ),
);
/** A language and every one it holds pieces of, however deep. */
const whole = (name: string, found = new Set<string>()) => {
  if (found.has(name)) return found;
  found.add(name);
  for (const inner of GRAMMARS[name]!.within ?? []) whole(inner, found);
  return found;
};

type Lowlight = ReturnType<typeof createLowlight>;
let core: Promise<Lowlight> | undefined;
let lowlight: Lowlight | undefined;
/** The languages ready to highlight in, by name. */
const [known, setKnown] = createSignal<ReadonlySet<string>>(new Set());
const loading = new Map<string, Promise<void>>();

/** Reads what a language needs, once; a block naming none Studio knows reads nothing. */
export function loadGrammar(lang: string | undefined): Promise<void> {
  const name = lang && names.get(lang);
  if (!name) return Promise.resolve();
  const under = loading.get(name);
  if (under) return under;
  core ??= import("lowlight").then((m) => (lowlight = m.createLowlight()));
  const done = Promise.all([
    core,
    ...[...whole(name)].map(async (n) => [n, (await GRAMMARS[n]!.load()).default] as const),
  ]).then(
    ([l, ...grammars]) => {
      for (const [n, grammar] of grammars) if (!l.registered(n)) l.register(n, grammar);
      setKnown((was) => new Set([...was, name]));
    },
    () => {
      // Offline, say: it stays plain, and the next block to name it asks again.
      loading.delete(name);
      if (!lowlight) core = undefined;
    },
  );
  loading.set(name, done);
  return done;
}

/** Whether a language has loaded. */
export const loaded = (lang: string | undefined) => known().has(names.get(lang ?? "") ?? "");

/** Text in a language that has loaded, as highlighted nodes. */
export const highlight = (lang: string, text: string) =>
  lowlight!.highlight(names.get(lang)!, text).children;
