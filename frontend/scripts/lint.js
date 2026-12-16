// Studio's own lint rules: screens compose src/ui and the theme tokens rather than styling controls themselves.

const RAW_STYLE = new RegExp(
  [
    // Colours come from semantic tokens.
    String.raw`\b(?:bg|text|border|ring|fill|stroke|from|to|via|shadow|outline|accent|decoration)-(?:black|white)\b`,
    // Arbitrary values, except grid templates, safe-area insets and aria or data variants.
    String.raw`(?<!grid-(?:cols|rows)|aria|data)-\[(?![^\]]*env\()`,
    // Stacking and timing come from the layer and motion tokens.
    String.raw`\bz-\d`,
    String.raw`\bduration-\d`,
    // An important override restyles a shared control.
    String.raw`(?:^|\s)[\w:.%/()[\]-]*-[\w.%/()[\]-]*!(?=\s|$)`,
    // HeroUI's component classes belong to src/ui.
    String.raw`\b(?:button|chip|tabs|toggle-button|select|menu-item|list-box|dropdown|modal|drawer)(?:--|__)`,
  ].join("|"),
);

const CONTROLS = new Set(["button", "input", "textarea", "select"]);

export default {
  meta: { name: "studio" },
  rules: {
    "no-raw-style": {
      create(context) {
        const check = (node, text) => {
          const m = RAW_STYLE.exec(text);
          if (m)
            context.report({
              node,
              message: `Use a theme token or a src/ui component, not "${m[0].trim()}".`,
            });
        };
        return {
          Literal(node) {
            if (typeof node.value === "string" && node.parent?.type !== "ImportDeclaration")
              check(node, node.value);
          },
          TemplateElement(node) {
            check(node, node.value.raw);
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
    "no-raw-control": {
      create(context) {
        return {
          JSXOpeningElement(node) {
            const name = node.name.type === "JSXIdentifier" ? node.name.name : "";
            if (CONTROLS.has(name))
              context.report({ node, message: `Use a src/ui control, not <${name}>.` });
          },
        };
      },
    },
  },
};
