// Studio's own lint rules.
import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { inward } from "./parts.ts";

/** The web plugins, as their catalogue names them. */
const plugins = new Set(
  Array.from(
    readFileSync(new URL("../src/data/plugins/catalogue.ts", import.meta.url), "utf8").matchAll(
      /^ {2}(\w+): \(\) => import\(/gm,
    ),
    (m) => m[1],
  ),
);
if (!plugins.size) throw new Error("No plugins read from src/data/plugins/catalogue.ts");
/** The plugin whose screens a path is in, if any. */
const pluginOf = (path) => {
  const id = /\/src\/features\/([^/]+)\//.exec(path)?.[1];
  return id && plugins.has(id) ? id : undefined;
};

/**
 * The features from lowest to highest: each imports only from those before it, so no two ever import
 * each other. What two share goes in `src/app/`, or in the lower one; a screen a lower one shows but
 * a higher one owns goes through `src/app/pages/slots.ts`.
 */
export const LAYERS = [
  "models",
  "config",
  "composer",
  "items",
  "gallery",
  "viewer",
  "characters",
  "iterate",
  "activity",
  "taste",
  "compare",
  "storyboard",
  "chat",
  "browse",
  "civitai",
  "reddit",
  "library",
  "dream",
  "shares",
  "mcp",
  "push",
  "settings",
  "setup",
  "auth",
  "shell",
];
/**
 * What sits beneath the features, each with those it may import besides itself: a feature may import
 * them all. Two files are let off: `ui/menus/menu-items.ts`, which names the API's type for the items a
 * selection's rows run on, and `data/plugins/catalogue.ts` (`.oxlintrc.json`), which names each
 * plugin's events file.
 * - `api`: Studio's API, its types and the addresses of its files.
 * - `lib`: what a browser does.
 * - `theme`: the look an account chose.
 * - `ui`: components, one per job, knowing nothing of features, data or routes.
 * - `pwa`: the service worker, updates and push.
 * - `data`: the cache, over query-core alone: its keys and reads, and how events change it.
 * - `queries`: the hooks and changes screens call, over `data`.
 * - `app`: what features share that neither can import from the other.
 */
export const BENEATH = {
  api: [],
  lib: [],
  theme: ["api", "lib"],
  ui: ["lib"],
  pwa: ["api", "lib"],
  data: ["api"],
  queries: ["api", "data", "lib", "pwa", "ui"],
  app: ["api", "data", "lib", "pwa", "queries", "theme", "ui"],
};
/** What is wrong with a file importing another, by the folders under `src/` they sit in; undefined when nothing is. */
export const upward = (from, to) => {
  // From `frontend/`, as a checkout may itself be under a folder named `src`.
  const of = (path) => /\/frontend\/src\/(?:features\/([^/]+)|([^/]+))\//.exec(path);
  const [source, target] = [of(from), of(to)];
  if (source && /\/frontend\/src\/main(\.tsx)?$/.test(to))
    return "main.tsx starts Studio, so nothing imports it.";
  if (!source || !target) return undefined;
  const [, feature, layer] = target,
    own = source[2];
  for (const name of [own, layer])
    if (name && !BENEATH[name]) return `Give src/${name}/ its place in BENEATH (scripts/lint.js).`;
  if (own)
    return layer === own || BENEATH[own].includes(layer)
      ? undefined
      : `src/${own}/ sits beneath ${feature ? "the features" : `src/${layer}/, or apart from it`}, so it can't import it (BENEATH in scripts/lint.js).`;
  if (!feature || feature === source[1]) return undefined;
  for (const name of [source[1], feature])
    if (!LAYERS.includes(name))
      return `Give the ${name} feature its place in LAYERS (scripts/lint.js).`;
  return LAYERS.indexOf(feature) > LAYERS.indexOf(source[1])
    ? `The ${source[1]} feature sits below ${feature}, so it can't import it: share through src/app/.`
    : undefined;
};
/** What is wrong with a plugin's file importing another plugin's; undefined when nothing is. */
const across = (from, to) => {
  const own = pluginOf(from),
    other = pluginOf(`${to}/`);
  return own && other && other !== own
    ? `The ${own} plugin imports the ${other} plugin.`
    : undefined;
};

/** The static text of a path a file names, `*` standing for what a template literal fills in. */
const pathOf = (node) =>
  node?.type === "TemplateLiteral"
    ? node.quasis.map((q) => q.value.cooked).join("*")
    : typeof node?.value === "string"
      ? node.value
      : undefined;
/** Vitest's calls that name a module, as `vi.mock` does. */
const MOCKS = ["doMock", "doUnmock", "importActual", "importMock", "mock", "unmock"];
/** `frontend/`, where a glob's path from the root starts. */
const ROOT = new URL("..", import.meta.url).pathname;
/** Whether a call is Vite's `import.meta.glob`, but for one that reads files as text, which imports none. */
const importsGlob = ({ arguments: [, options], callee }) =>
  callee.object.type === "MetaProperty" &&
  callee.property.name === "glob" &&
  !options?.properties?.some((p) => p.key?.name === "query" && p.value.value === "?raw");
/**
 * Runs `check` on every module of Studio's a file names, resolved: in an import or export, a
 * dynamic import, a type (`import("./a").T`, `typeof import("./a")`), a test's mock or a glob, which
 * names each file it matches, or itself while it matches none.
 */
const eachImport = (context, check) => {
  const visit = (node, named) => {
    const spec = pathOf(named);
    if (!spec?.startsWith(".")) return;
    const message = check(context.filename, resolve(dirname(context.filename), spec));
    if (message) context.report({ node, message });
  };
  const source = (node) => visit(node, node.source);
  const glob = (node, named) => {
    const cwd = dirname(context.filename);
    const patterns = (named?.type === "ArrayExpression" ? named.elements : [named])
      .map((n) => pathOf(n)?.replace(/^(!?)\//, `$1${ROOT}`))
      .filter(Boolean);
    const exclude = patterns.filter((p) => p.startsWith("!")).map((p) => p.slice(1));
    for (const pattern of patterns.filter((p) => !p.startsWith("!"))) {
      const files = globSync(pattern, { cwd, exclude });
      const message = (files.length ? files : [pattern])
        .map((file) => check(context.filename, resolve(cwd, file)))
        .find(Boolean);
      if (message) context.report({ node, message });
    }
  };
  return {
    CallExpression(node) {
      const { callee } = node;
      if (callee.type !== "MemberExpression") return;
      if (callee.object.name === "vi" && MOCKS.includes(callee.property.name))
        visit(node, node.arguments[0]);
      else if (importsGlob(node)) glob(node, node.arguments[0]);
    },
    ExportAllDeclaration: source,
    ExportNamedDeclaration: source,
    ImportDeclaration: source,
    ImportExpression: source,
    TSImportType: source,
  };
};

/** Where cache keys are written: `src/data`, and a plugin's one `cache.ts` (the rule in `parts.ts`). */
const keyHome = (path) =>
  /\/frontend\/src\/data\/|\.(?:test|fixture)\.tsx?$/.test(path) ||
  (!!pluginOf(path) && /\/features\/[^/]+\/(?:[^/]+\/)?cache\.ts$/.test(path));
/** A query client's calls that take a key first. */
const KEYED = ["getQueryData", "getQueryState", "setQueryData", "setQueryDefaults"];

export default {
  meta: { name: "studio" },
  rules: {
    // A cache key has one home, so what fills a query and what refreshes it can't come to differ.
    // A plugin's key is known anywhere by its first word. A core one is known only where a query
    // takes it: written there, on either side of a choice, or in a variable or function of the same
    // file. One held in an object or a list, passed to a function or imported goes unseen.
    "cache-keys": {
      create(context) {
        if (keyHome(context.filename)) return {};
        const bare = (node) =>
          /^TS(?:As|Satisfies)/.test(node?.type) ? bare(node.expression) : node;
        /** Whether an array is a key written as text, or built from another key (`[...keys.sets, "all"]`). */
        const written = ({ elements: [first] }) => {
          if (first?.type !== "SpreadElement") return pathOf(first) !== undefined;
          const { argument } = first;
          const from = argument.type === "CallExpression" ? argument.callee : argument;
          return from.type === "MemberExpression" && /^keys$|Keys$/.test(from.object.name);
        };
        /** What a name of this file's own stands for: a variable's value, or a function. */
        const named = (id) => {
          for (let scope = context.sourceCode.getScope(id); scope; scope = scope.upper) {
            const def = scope.set.get(id.name)?.defs[0];
            if (def?.type === "FunctionName") return def.node;
            // A value taken out of another is no key written here.
            if (def) return def.node.id?.type === "Identifier" ? def.node.init : undefined;
          }
        };
        /** What a function's own `return`s, or an arrow's expression, give. */
        const returned = (fn) =>
          fn?.body?.type === "BlockStatement"
            ? fn.body.body.filter((n) => n.type === "ReturnStatement").map((n) => n.argument)
            : [fn?.body];
        const seen = new Set();
        /** Reports each key written in what a query takes, once. */
        const visit = (key) => {
          const node = bare(key);
          if (!node || seen.has(node)) return;
          seen.add(node);
          if (node.type === "ConditionalExpression")
            [node.consequent, node.alternate].forEach(visit);
          else if (node.type === "Identifier") visit(named(node));
          else if (node.type === "CallExpression" && node.callee.type === "Identifier")
            returned(named(node.callee)).forEach(visit);
          // `ArrayExpression` below reports a plugin's.
          else if (node.type === "ArrayExpression" && written(node))
            if (pathOf(node.elements[0]) !== "plugin") report(node);
        };
        const report = (node) =>
          context.report({
            node,
            message:
              "Name this cache key in its home, src/data or its plugin's cache.ts (scripts/parts.ts).",
          });
        return {
          ArrayExpression(node) {
            if (pathOf(node.elements[0]) === "plugin" && node.elements.length > 1) report(node);
          },
          CallExpression({ arguments: [key], callee }) {
            const called = callee.type === "MemberExpression" && callee.property.name;
            if (KEYED.includes(called)) visit(key);
          },
          Property(node) {
            if (node.key.name === "queryKey") visit(node.value);
          },
        };
      },
    },
    // Solid matches <For> rows by reference, so a list of objects built afresh (mapped or from
    // entries) remounts every row each time it recomputes, unless `keyed` names each item.
    "keyed-derived-for": {
      create(context) {
        const builds = (n) =>
          !!n &&
          typeof n === "object" &&
          !/Function/.test(n.type) &&
          ((n.type === "CallExpression" &&
            n.callee.type === "MemberExpression" &&
            ["map", "flatMap", "entries", "from"].includes(n.callee.property.name)) ||
            Object.entries(n).some(
              ([k, v]) =>
                k !== "parent" &&
                !/^(type|start|end|range|loc)$/.test(k) &&
                (Array.isArray(v) ? v.some(builds) : builds(v)),
            ));
        return {
          JSXOpeningElement(node) {
            if (node.name.type !== "JSXIdentifier" || node.name.name !== "For") return;
            const attr = (name) =>
              node.attributes.find((a) => a.type === "JSXAttribute" && a.name.name === name);
            const each = attr("each")?.value?.expression;
            if (each && !attr("keyed") && builds(each))
              context.report({
                node,
                message: "This list is built afresh, so give <For> a `keyed` naming each item.",
              });
          },
        };
      },
    },
    // A button showing only an icon says nothing until hovered or read out, so it needs a name:
    // `label` on Button (its accessible name and tooltip), or `aria-label` and `title` on a raw one.
    "icon-button-name": {
      create(context) {
        const blank = (c) => c.type === "JSXText" && !c.value.trim();
        // An icon, or a choice between icons: `<Show>` around them or a conditional of them.
        const icon = (c) =>
          !!c &&
          ((c.type === "JSXElement" &&
            (c.openingElement.name.name === "Icon" ||
              (["Show", "span"].includes(c.openingElement.name.name) &&
                c.children.filter((x) => !blank(x)).every(icon)))) ||
            (c.type === "JSXExpressionContainer" && icon(c.expression)) ||
            (c.type === "ConditionalExpression" && icon(c.consequent) && icon(c.alternate)) ||
            (c.type === "LogicalExpression" && icon(c.right)));
        return {
          JSXElement(node) {
            const open = node.openingElement;
            // Kobalte's own buttons too: `KButton` and a number field's `NumberField.DecrementTrigger`.
            const tag =
              open.name.type === "JSXMemberExpression" ? open.name.property.name : open.name.name;
            if (
              !["Button", "button", "KButton", "DecrementTrigger", "IncrementTrigger"].includes(tag)
            )
              return;
            const shown = node.children.filter((c) => !blank(c));
            if (!shown.length || !shown.every(icon)) return;
            const has = (name) =>
              open.attributes.some((a) => a.type === "JSXAttribute" && a.name.name === name);
            if (tag === "Button" ? has("label") : has("aria-label") && has("title")) return;
            context.report({
              node: open,
              message:
                tag === "Button"
                  ? "An icon-only Button needs `label`, its name and tooltip."
                  : "An icon-only button needs `aria-label` and `title`.",
            });
          },
        };
      },
    },
    // Imports point down: features in the order of LAYERS, over what BENEATH lists, in its own order.
    "feature-layers": {
      create: (context) => eachImport(context, upward),
    },
    // A divided feature's folders import one way, and other features only what each one opens.
    "feature-parts": {
      create: (context) => eachImport(context, inward),
    },
    // A plugin's screens never import another plugin's, so either can be off; shared pieces live in
    // core screens, src/ui or src/lib.
    "plugin-imports": {
      create: (context) => eachImport(context, across),
    },
  },
};
