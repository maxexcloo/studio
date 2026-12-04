// The section contract shared by Library and Settings, and the Library plugin's own sections:
// record lists, plus Civitai and Reddit as sources contributed by their plugins.
import type { ReactNode } from "react";

import { Browse } from "./Browse";
import { type Kind, KINDS, type Rec, RECORDS } from "./data";
import { Records } from "./Records";
import { seedRecords } from "./store";

export type Place = "about" | "admin" | "library" | "personal" | "sources";

export const PLACES: { id: Place; title?: string }[] = [
  { id: "library", title: "Library" },
  { id: "sources", title: "Sources" },
  { id: "personal", title: "Settings" },
  { id: "admin", title: "Administration" },
  { id: "about" },
];

export type Section = {
  /** A browsing source with its own media grid rather than a form. */
  browse?: boolean;
  id: string;
  /** The record list behind the section, for counts and search. */
  list?: string;
  place: Place;
  /** The plugin that contributes it; core sections have none. */
  plugin?: string;
  render: (open?: string) => ReactNode;
  title: string;
};

/** A section backed by a record list: list, detail, edit, delete. */
export function listSection(id: string, kind: Kind, place: Place, records: Rec[]): Section {
  seedRecords({ [id]: records });
  return {
    id,
    list: id,
    place,
    render: (open) => <Records kind={kind} list={id} open={open} />,
    title: kind.plural,
  };
}

const LISTS = [
  "inbox",
  "models",
  "loras",
  "styles",
  "guides",
  "instructions",
  "templates",
  "people",
  "imports",
];

export const LIBRARY_SECTIONS: Section[] = [
  ...LISTS.map((id) => listSection(id, KINDS[id]!, "library", RECORDS[id] ?? [])),
  ...["civitai", "reddit"].map((id) => ({
    browse: true,
    id,
    place: "sources" as const,
    plugin: id,
    render: () => <Browse source={id} />,
    title: id === "civitai" ? "Civitai" : "Reddit",
  })),
];
