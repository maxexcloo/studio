// Studio's own lint rules.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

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
