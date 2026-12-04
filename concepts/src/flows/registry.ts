// Concepts live in src/flows/<flow>/<concept>/ with an index.tsx (default export: the concept)
// and a meta.ts (default export: ConceptMeta). They are discovered here; nothing else to edit.
import type { ComponentType } from "react";

export type ConceptMeta = {
  /** One sentence: the idea being tested. */
  summary: string;
  title: string;
};

export type Concept = ConceptMeta & {
  flow: string;
  id: string;
  load: () => Promise<{ default: ComponentType }>;
  path: string;
};

export const FLOWS = [
  { id: "feed", title: "Feed" },
  { id: "viewer", title: "Viewer" },
  { id: "dream-compare", title: "Dream & Compare" },
  { id: "library-settings", title: "Library & Settings" },
] as const;

/** Each flow is explored as concepts A, B and C. */
export const SLOTS = ["a", "b", "c"] as const;

const metas = import.meta.glob<ConceptMeta>("./*/*/meta.ts", { eager: true, import: "default" });
const modules = import.meta.glob<{ default: ComponentType }>("./*/*/index.tsx");

export const concepts: Concept[] = Object.entries(metas).flatMap(([file, meta]) => {
  const [, flow = "", id = ""] = file.split("/");
  const load = modules[`./${flow}/${id}/index.tsx`];
  return load ? [{ ...meta, flow, id, load, path: `/c/${flow}/${id}` }] : [];
});
