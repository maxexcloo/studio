// Studio's own lint rules.
import { readFileSync } from "node:fs";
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
 * a higher one owns goes through `src/app/slots.ts`.
 */
export const LAYERS = [
  "models",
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
  "settings",
  "setup",
  "auth",
  "shell",
];
/** What is wrong with a file importing another, by the folders under `src/` they sit in; undefined when nothing is. */
export const upward = (from, to) => {
  const of = (path) =>
    /\/src\/(?:features\/([^/]+)|(?:app|api|data|lib|queries|theme|ui))\//.exec(path);
  const [source, target] = [of(from), of(to)];
  if (!source || !target) return undefined;
  const feature = target[1];
  if (!source[1])
    return feature || (to.includes("/src/app/") && !from.includes("/src/app/"))
      ? "What sits beneath the features never imports them, nor `src/app/`, which sits between."
      : undefined;
  if (!feature || feature === source[1]) return undefined;
  for (const name of [source[1], feature])
    if (!LAYERS.includes(name))
      return `Give the ${name} feature its place in LAYERS (scripts/lint.js).`;
  return LAYERS.indexOf(feature) > LAYERS.indexOf(source[1])
    ? `The ${source[1]} feature sits below ${feature}, so it can't import it: share through src/app/.`
    : undefined;
};
export default {
  meta: { name: "studio" },
  rules: {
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
    // Imports point down: features in the order of LAYERS, over `src/app/`, over everything else.
    "feature-layers": {
      create(context) {
        const check = (node) => {
          const spec = node.source?.value;
          if (typeof spec !== "string" || !spec.startsWith(".")) return;
          const message = upward(context.filename, resolve(dirname(context.filename), spec));
          if (message) context.report({ node, message });
        };
        return {
          ExportAllDeclaration: check,
          ExportNamedDeclaration: check,
          ImportDeclaration: check,
          ImportExpression: check,
        };
      },
    },
    // A divided feature's folders import one way, and other features only what each one opens.
    "feature-parts": {
      create(context) {
        const check = (node) => {
          const spec = node.source?.value;
          if (typeof spec !== "string" || !spec.startsWith(".")) return;
          const message = inward(context.filename, resolve(dirname(context.filename), spec));
          if (message) context.report({ node, message });
        };
        return {
          ExportAllDeclaration: check,
          ExportNamedDeclaration: check,
          ImportDeclaration: check,
          ImportExpression: check,
        };
      },
    },
    // A plugin's screens never import another plugin's, so either can be off; shared pieces live in
    // core screens, src/ui or src/lib.
    "plugin-imports": {
      create(context) {
        const own = pluginOf(context.filename);
        if (!own) return {};
        const check = (node) => {
          const spec = node.source?.value;
          if (typeof spec !== "string" || !spec.startsWith(".")) return;
          const other = pluginOf(resolve(dirname(context.filename), spec) + "/");
          if (other && other !== own)
            context.report({ node, message: `The ${own} plugin imports the ${other} plugin.` });
        };
        return { ImportDeclaration: check, ImportExpression: check, ExportNamedDeclaration: check };
      },
    },
  },
};
