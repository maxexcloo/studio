// Studio's own lint rules.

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
  },
};
