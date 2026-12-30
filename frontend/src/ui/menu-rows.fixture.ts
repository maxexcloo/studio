import type { MenuItem } from "./menu";
import { redLast } from "./menu-items";

/** A menu's sections as it shows them, each a list of its rows' labels, a submenu's after its own. */
export const sectionsOf = (items: MenuItem[]) => {
  const out: string[][] = [];
  for (const m of redLast(items)) {
    if (m.divider || !out.length) out.push([]);
    out.at(-1)!.push(m.items ? `${m.label}: ${m.items.map((x) => x.label).join(", ")}` : m.label);
  }
  return out;
};
