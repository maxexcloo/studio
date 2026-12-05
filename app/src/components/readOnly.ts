// A form someone may read but not change, such as a shared Library record for a member or an
// administrator's own account: every row shows its value, and controls and media pickers go.
import type { Field, FormSection } from "@/ui/types";

const value = (field: Field, text: string): Field => ({
  id: field.id,
  kind: "value",
  label: "label" in field && field.label ? field.label : "",
  value: text,
});

function readOnlyField(field: Field): Field[] {
  switch (field.kind) {
    case "text":
      return [value(field, field.value || "—")];
    case "toggle":
      return [value(field, field.value ? "On" : "Off")];
    case "choice":
      return [
        value(field, field.options.find((option) => option.value === field.value)?.label ?? "—"),
      ];
    case "number":
      return [value(field, String(field.value))];
    case "media":
      return [value(field, field.items.length === 1 ? "1 Image" : `${field.items.length} Images`)];
    case "menu":
    case "button":
      return [];
    default:
      return [field];
  }
}

export const readOnly = (sections: FormSection[]): FormSection[] =>
  sections
    .filter((section) => !section.danger)
    .map((section) => ({ ...section, fields: section.fields.flatMap(readOnlyField) }));
