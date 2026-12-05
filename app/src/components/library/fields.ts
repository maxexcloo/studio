// Building blocks for Library forms. A record's data is a JSON object; each form edits the keys it
// knows, and every other key is kept as it was.
import type { JSONValue } from "studio-web/types";

import type { Field, FormSection, Option } from "@/ui/types";

export type Data = Record<string, JSONValue>;
/** Sets keys on the data; `undefined` removes a key, so Radiance's own default applies. */
export type Patch = Record<string, JSONValue | undefined>;
export type Setter = (patch: Patch) => void;

/** What a form needs beyond its record: Radiance's models, Library guides and recent images. */
export type FormContext = {
  admin: boolean;
  guides: Option[];
  images: { id: number; title: string }[];
  /** The LoRAs Radiance offers for the record's model. */
  loras: string[];
  models: Option[];
};

export type KindForm = {
  /** A new record's data. */
  initial?: Data;
  /** Keys this form edits; the rest show under Other Fields when present. */
  keys: string[];
  sections: (data: Data, set: Setter, context: FormContext) => FormSection[];
};

export const object = (value: JSONValue | undefined): Data =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
export const text = (value: JSONValue | undefined) => (typeof value === "string" ? value : "");
export const list = (value: JSONValue | undefined) => (Array.isArray(value) ? value : []);

/** The object with the patch applied; undefined values remove keys. */
export function merged(data: Data, patch: Patch): Data {
  const next = { ...data };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

export const textField = (
  data: Data,
  set: Setter,
  key: string,
  label: string,
  placeholder = "",
  multiline = false,
): Field => ({
  id: key,
  kind: "text",
  label,
  multiline,
  onChange: (value) => set({ [key]: value === "" ? undefined : value }),
  placeholder,
  value: text(data[key]),
});

/** A number Radiance defaults when left empty, so it is typed rather than ranged. */
export const numberField = (data: Data, set: Setter, key: string, label: string): Field => ({
  id: key,
  kind: "text",
  label,
  numeric: true,
  // Unfinished text such as "-" changes nothing until it reads as a number or is cleared.
  onChange: (value) => {
    const number = Number(value.trim());
    if (value.trim() === "") set({ [key]: undefined });
    else if (Number.isFinite(number)) set({ [key]: number });
  },
  placeholder: "Default",
  value: typeof data[key] === "number" ? String(data[key]) : "",
});

export const toggleField = (
  data: Data,
  set: Setter,
  key: string,
  label: string,
  description?: string,
): Field => ({
  ...(description ? { description } : {}),
  id: key,
  kind: "toggle",
  label,
  onChange: (value) => set({ [key]: value }),
  value: data[key] === true,
});

/** A choice whose first option, Default, leaves the key unset. */
export const choiceField = (
  data: Data,
  set: Setter,
  key: string,
  label: string,
  options: Option[],
  unset = "Default",
): Field => ({
  id: key,
  kind: "choice",
  label,
  onChange: (value) => set({ [key]: value === "" ? undefined : value }),
  options: unset ? [{ label: unset, value: "" }, ...options] : options,
  style: "menu",
  value: text(data[key]),
});

/** Comma-separated words, stored as a list of strings. */
export const wordsField = (data: Data, set: Setter, key: string, label: string): Field => ({
  id: key,
  kind: "text",
  label,
  onChange: (value) => {
    const words = value
      .split(",")
      .map((word) => word.trim())
      .filter(Boolean);
    set({ [key]: words.length ? words : undefined });
  },
  placeholder: "Comma separated",
  value: list(data[key]).map(String).join(", "),
});

/** The keys a form does not know, which imported records may carry. */
export const otherOf = (data: Data, keys: string[]): Data =>
  Object.fromEntries(Object.entries(data).filter(([key]) => !keys.includes(key)));

/** Those keys as JSON, shown only where the record already has them. */
export function otherSection(
  other: Data,
  edited: string | null,
  onChange: (value: string) => void,
): FormSection[] {
  if (edited === null && Object.keys(other).length === 0) return [];
  return [
    {
      fields: [
        {
          id: "other",
          kind: "text",
          label: "Other Fields",
          multiline: true,
          onChange,
          placeholder: "{}",
          value: edited ?? JSON.stringify(other, null, 2),
        },
      ],
      footer: "Imported settings this form does not edit, kept as JSON.",
      id: "other",
      title: "Other Fields",
    },
  ];
}

/** Puts edited Other Fields back beside the known keys; undefined when the JSON is invalid. */
export function withOther(data: Data, keys: string[], edited: string | null): Data | undefined {
  if (edited === null) return data;
  try {
    const parsed = object(JSON.parse(edited || "{}") as JSONValue);
    const known = Object.fromEntries(Object.entries(data).filter(([key]) => keys.includes(key)));
    return { ...otherOf(parsed, keys), ...known };
  } catch {
    return undefined;
  }
}
