import type { DreamConstraints } from "studio-web/types";

// A Dream project as editable text: lists are typed comma-separated and ranges as numbers, then
// read back into the project when saved. Also the sheet's one-line summary of each limit.
import type { DreamProjectInput } from "@/data/dreamProjects";
import type { Field, FormSection, Option } from "@/ui/types";

const RANGES = [
  ["steps", "Steps"],
  ["cfg", "CFG"],
  ["seconds", "Seconds"],
  ["count", "Count"],
] as const;
type Range = (typeof RANGES)[number][0];
const ASPECTS = [
  ["square", "Square"],
  ["portrait", "Portrait"],
  ["landscape", "Landscape"],
] as const;

export type ProjectForm = {
  aspects: string[];
  avoid: string;
  description: string;
  favourites: string;
  loras: string;
  models: string;
  name: string;
  noLoras: boolean;
  person: string;
  ranges: Record<Range, { max: string; min: string }>;
  resolutions: string;
  styles: string;
  theme: string;
  transparent: "any" | "off" | "on";
};

const list = (values?: string[] | null) => (values ?? []).join(", ");
const split = (text: string) =>
  text
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
const number = (text: string) => (text.trim() === "" ? undefined : Number(text));

export function formOf(input: DreamProjectInput): ProjectForm {
  const c = input.constraints;
  return {
    aspects: c.aspects ?? [],
    avoid: input.brief.avoid ?? "",
    description: input.brief.description,
    favourites: list(input.brief.loras),
    loras: list(c.loras),
    models: list(c.models),
    name: input.name,
    noLoras: c.noLoras ?? false,
    person: input.person ?? "",
    ranges: Object.fromEntries(
      RANGES.map(([key]) => [
        key,
        { max: String(c.ranges?.[key]?.max ?? ""), min: String(c.ranges?.[key]?.min ?? "") },
      ]),
    ) as ProjectForm["ranges"],
    resolutions: list(c.resolutions),
    styles: input.brief.styles ?? "",
    theme: input.animationTheme ?? "",
    transparent: c.transparent === undefined ? "any" : c.transparent ? "on" : "off",
  };
}

export function inputFrom(form: ProjectForm, base: DreamProjectInput): DreamProjectInput {
  const ranges = Object.fromEntries(
    RANGES.flatMap(([key]) => {
      const span = { max: number(form.ranges[key].max), min: number(form.ranges[key].min) };
      return span.min === undefined && span.max === undefined ? [] : [[key, span]];
    }),
  );
  return {
    ...base,
    animationTheme: form.theme.trim() || undefined,
    brief: {
      avoid: form.avoid,
      description: form.description,
      loras: split(form.favourites),
      styles: form.styles,
    },
    constraints: {
      aspects: form.aspects,
      loras: form.noLoras ? [] : split(form.loras),
      models: split(form.models),
      noLoras: form.noLoras,
      ranges,
      resolutions: split(form.resolutions),
      transparent: form.transparent === "any" ? undefined : form.transparent === "on",
    },
    name: form.name,
    person: form.person || undefined,
  };
}

/** The limits a project sets, as label and value, for its sheet. */
export function limitRows(c: DreamConstraints): [string, string][] {
  const rows: [string, string][] = [];
  if (c.models?.length) rows.push(["Models", list(c.models)]);
  if (c.aspects?.length) rows.push(["Aspects", list(c.aspects)]);
  if (c.resolutions?.length) rows.push(["Resolutions", list(c.resolutions)]);
  if (c.noLoras) rows.push(["LoRAs", "None"]);
  else if (c.loras?.length) rows.push(["Allowed LoRAs", list(c.loras)]);
  if (c.transparent !== undefined) rows.push(["Transparency", c.transparent ? "On" : "Off"]);
  for (const [key, label] of RANGES) {
    const span = c.ranges?.[key];
    if (span?.min !== undefined && span.max !== undefined)
      rows.push([label, `${span.min}–${span.max}`]);
    else if (span?.min !== undefined) rows.push([label, `≥ ${span.min}`]);
    else if (span?.max !== undefined) rows.push([label, `≤ ${span.max}`]);
  }
  return rows;
}

const text = (
  id: keyof ProjectForm,
  label: string,
  placeholder: string,
  form: ProjectForm,
  change: (patch: Partial<ProjectForm>) => void,
  multiline?: boolean,
): Field => ({
  id,
  kind: "text",
  label,
  multiline,
  onChange: (value) => change({ [id]: value }),
  placeholder,
  value: form[id] as string,
});

/** The editor's sections, in legacy's order. */
export function projectSections(
  form: ProjectForm,
  change: (patch: Partial<ProjectForm>) => void,
  people: Option[],
  /** Suggest or Improve Brief, while the assistant is available. */
  writeBrief?: Field,
): FormSection[] {
  const range = (key: Range, end: "max" | "min", label: string): Field => ({
    id: `${key}-${end}`,
    kind: "text",
    label: `${label} ${end === "min" ? "Min" : "Max"}`,
    numeric: true,
    onChange: (value) =>
      change({ ranges: { ...form.ranges, [key]: { ...form.ranges[key], [end]: value } } }),
    placeholder: "Any",
    value: form.ranges[key][end],
  });
  return [
    {
      fields: [
        text("name", "Name", "Name", form, change),
        text(
          "description",
          "Brief",
          "What the work shows, the people’s looks and any standing rules.",
          form,
          change,
          true,
        ),
        ...(writeBrief ? [writeBrief] : []),
        text("styles", "Style", "How it looks: medium, light, mood.", form, change, true),
        text("avoid", "Avoid", "What prompts must never name, separated by commas.", form, change),
      ],
      id: "brief",
    },
    {
      fields: [
        {
          id: "person",
          kind: "choice",
          label: "Person",
          onChange: (person) => change({ person }),
          options: [{ label: "Unpinned", value: "" }, ...people],
          style: "menu",
          value: form.person,
        },
        text("theme", "Animation Theme", "Automatic", form, change),
      ],
      footer: "Dream animates liked images when videos are enabled.",
      id: "pinned",
      title: "Pinned",
    },
    {
      fields: [
        text("models", "Models", "Any", form, change),
        ...ASPECTS.map(([value, label]): Field => ({
          id: `aspect-${value}`,
          kind: "check",
          label,
          onChange: (on) =>
            change({
              aspects: on
                ? [...form.aspects, value]
                : form.aspects.filter((each) => each !== value),
            }),
          value: form.aspects.includes(value),
        })),
        text("resolutions", "Resolutions", "Any, such as 1024x1536", form, change),
        {
          description: "Off runs none.",
          id: "loras-on",
          kind: "toggle",
          label: "LoRAs",
          onChange: (on) => change({ noLoras: !on }),
          value: !form.noLoras,
        },
        ...(form.noLoras ? [] : [text("loras", "Allowed LoRAs", "Any", form, change)]),
        text("favourites", "Favourite LoRAs", "None", form, change),
        {
          id: "transparent",
          kind: "choice",
          label: "Transparency",
          onChange: (value) => change({ transparent: value as ProjectForm["transparent"] }),
          options: [
            { label: "Any", value: "any" },
            { label: "Off", value: "off" },
            { label: "On", value: "on" },
          ],
          style: "segmented",
          value: form.transparent,
        },
        ...RANGES.flatMap(([key, label]) => [range(key, "min", label), range(key, "max", label)]),
      ],
      footer: "Lists are separated by commas; an empty one allows any value.",
      id: "limits",
      title: "Generation Limits",
    },
  ];
}
