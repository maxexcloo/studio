// Sample records for every Library and Administration list. Shared by concepts A, B and C so
// they differ only in their shell. No real data.

import { ADMIN_RECORDS, f, ro } from "./admin-data";

export type RecordField = { edit?: boolean; label: string; value: string };

export type Rec = {
  /** Secondary actions in the record's menu; Delete is always last and confirmed. */
  actions?: string[];
  detail: string;
  fields: RecordField[];
  id: string;
  /** Catalogue index for a preview image. */
  media?: number;
  /** The one filled action on the record, e.g. Approve. */
  primary?: string;
  /** Applied the moment they change. */
  switches?: { label: string; on: boolean }[];
  title: string;
};

/** What a list calls its records and its delete action. */
export type Kind = { delete: string; noun: string; plural: string };

export const KINDS: Record<string, Kind> = {
  accounts: { delete: "Remove Account", noun: "Account", plural: "Accounts" },
  groups: { delete: "Delete Group", noun: "Group", plural: "Groups" },
  guides: { delete: "Delete Guide", noun: "Guide", plural: "Prompting Guides" },
  imports: { delete: "Discard Import", noun: "Import", plural: "Imports" },
  inbox: { delete: "Decline", noun: "Proposal", plural: "Inbox" },
  instructions: {
    delete: "Delete Instruction",
    noun: "Instruction",
    plural: "Writer Instructions",
  },
  limits: { delete: "Remove Limit", noun: "Limit", plural: "Usage Limits" },
  loras: { delete: "Remove LoRA", noun: "LoRA", plural: "LoRAs" },
  models: { delete: "Delete Model", noun: "Model", plural: "Models" },
  people: { delete: "Delete Person", noun: "Person", plural: "People" },
  styles: { delete: "Delete Style", noun: "Style", plural: "Prompt Styles" },
  templates: { delete: "Delete Template", noun: "Template", plural: "Templates" },
};

export const RECORDS: Record<string, Rec[]> = {
  ...ADMIN_RECORDS,
  guides: [
    {
      detail: "Bound to Aurora XL, Lumen Turbo",
      fields: [
        f("Name", "Aurora Prompting"),
        f("Guide", "Lead with the subject, then light, lens and mood. Avoid negative prompts."),
        f("Bound Models", "Aurora XL, Lumen Turbo"),
      ],
      id: "aurora-guide",
      title: "Aurora Prompting",
    },
    {
      detail: "Bound to Drift Motion",
      fields: [
        f("Name", "Motion Prompting"),
        f("Guide", "Describe one camera move and one subject action per clip."),
        f("Bound Models", "Drift Motion"),
      ],
      id: "motion-guide",
      title: "Motion Prompting",
    },
  ],
  imports: [
    {
      actions: ["Describe", "Substitute…"],
      detail: "Checkpoint · 6.9 GB · ready to review",
      fields: [
        ro("File", "aurora-xl-v5.safetensors"),
        ro("Source", "Civitai"),
        f("Description", "Aurora XL, fifth release"),
      ],
      id: "aurora-v5",
      primary: "Draft Model",
      title: "aurora-xl-v5",
    },
    {
      actions: ["Pause Download"],
      detail: "LoRA · downloading, 62 %",
      fields: [
        ro("File", "ember-grain-v2.safetensors"),
        ro("Source", "Civitai"),
        f("Description", ""),
      ],
      id: "ember-v2",
      title: "ember-grain-v2",
    },
    {
      actions: ["Describe", "Download"],
      detail: "Offer · Radiance cannot load this format",
      fields: [ro("File", "mystery-merge.ckpt"), ro("Source", "Upload"), f("Description", "")],
      id: "mystery",
      primary: "Substitute…",
      title: "mystery-merge",
    },
  ],
  inbox: [
    {
      actions: ["Open Model"],
      detail: "Radiance found a new model; a draft is ready",
      fields: [
        ro("From", "Radiance discovery"),
        ro("Change", "New model Lumen Turbo with Studio defaults"),
      ],
      id: "lumen",
      primary: "Approve",
      title: "Lumen Turbo",
    },
    {
      detail: "Dream suggests a style from your ratings",
      fields: [
        ro("From", "Dream"),
        f("Style", "Golden Hour: warm low sun, long shadows, soft haze"),
      ],
      id: "golden",
      primary: "Approve",
      title: "Golden Hour Style",
    },
    {
      actions: ["Compare Versions"],
      detail: "Sam proposed a guide change",
      fields: [ro("From", "Sam"), ro("Change", "Adds a lens section to Aurora Prompting")],
      id: "guide-change",
      primary: "Approve",
      title: "Aurora Prompting Edit",
    },
  ],
  instructions: ["Enhance", "Describe", "Dream Ideas", "Card Ideas"].map((name) => ({
    detail: `Tells the writer how to ${name.toLowerCase()}`,
    fields: [
      ro("Task", name),
      f("Instructions", `Write in American English. ${name}: keep it concrete and under 80 words.`),
    ],
    id: name.toLowerCase().replace(" ", "-"),
    title: name,
  })),
  loras: ["Ember Film Grain", "Soft Focus", "Neon Ink", "Paper Cut"].map((name, index) => ({
    actions: ["Open on Civitai", "Show Previews"],
    detail: `${["Aurora XL", "Aurora XL", "Lumen Turbo", "Aurora XL"][index]} · ${[144, 96, 210, 72][index]} MB`,
    fields: [
      f("Name", name),
      f("Trigger Words", name.toLowerCase()),
      f("Default Weight", "0.8"),
      ro("Base Model", "Aurora XL"),
      ro("Source", "Civitai"),
    ],
    id: name.toLowerCase().replace(" ", "-"),
    media: 10 + index,
    switches: [{ label: "Show in Composer", on: index !== 3 }],
    title: name,
  })),
  models: [
    {
      actions: ["Duplicate", "Export", "Revert to Version 3", "Merge Duplicates…"],
      detail: "Image · Radiance aurora-xl-q8 · approved",
      fields: [
        f("Name", "Aurora XL"),
        f("Description", "Sharp, versatile stills"),
        ro("Radiance Model", "aurora-xl-q8"),
        f("Default Size", "1024 × 1024"),
        f("Steps", "28"),
        f("Guidance", "4.5"),
        f("Presets", "Portrait, Square, Cinematic"),
        ro("Version", "4, approved 2 Dec"),
      ],
      id: "aurora",
      media: 2,
      switches: [
        { label: "Show in Composer", on: true },
        { label: "Allow LoRAs", on: true },
      ],
      title: "Aurora XL",
    },
    {
      actions: ["Duplicate", "Export"],
      detail: "Video · Radiance drift-motion · approved",
      fields: [
        f("Name", "Drift Motion"),
        f("Description", "Short loops up to 6 s"),
        ro("Radiance Model", "drift-motion"),
        f("Default Size", "720 × 1280"),
        f("Steps", "30"),
        f("Guidance", "5"),
        f("Presets", "Loop, Pan"),
        ro("Version", "2, approved 28 Nov"),
      ],
      id: "drift",
      media: 4,
      switches: [
        { label: "Show in Composer", on: true },
        { label: "Allow LoRAs", on: false },
      ],
      title: "Drift Motion",
    },
    {
      actions: ["Compare With Aurora XL"],
      detail: "Image · Radiance lumen-turbo · draft",
      fields: [
        f("Name", "Lumen Turbo"),
        f("Description", ""),
        ro("Radiance Model", "lumen-turbo"),
        f("Default Size", "1024 × 1024"),
        f("Steps", "8"),
        f("Guidance", "1"),
        f("Presets", ""),
        ro("Version", "1, draft"),
      ],
      id: "lumen",
      media: 7,
      primary: "Approve",
      switches: [
        { label: "Show in Composer", on: false },
        { label: "Allow LoRAs", on: true },
      ],
      title: "Lumen Turbo",
    },
  ],
  people: ["Mara", "Kito", "The Lighthouse Keeper"].map((name, index) => ({
    actions: ["New Card Idea", "Generate Card Images"],
    detail: `${[6, 3, 9][index]} cards · ${[2, 0, 4][index]} ideas`,
    fields: [
      f("Name", name),
      f(
        "Description",
        ["Botanist, freckles, green coat", "Courier, shaved head, scar", "Old sailor, white beard"][
          index
        ] ?? "",
      ),
    ],
    id: name.toLowerCase().replaceAll(" ", "-"),
    media: 20 + index,
    title: name,
  })),
  styles: ["Cinematic", "Analog Film", "Ink Sketch", "Muse"].map((name, index) => ({
    detail: index === 3 ? "Uncensored · admins only" : "Prompt style",
    fields: [
      f("Name", name),
      f("Instructions", `Rewrite the prompt in a ${name.toLowerCase()} look.`),
    ],
    id: name.toLowerCase().replace(" ", "-"),
    switches: [
      { label: "Default Style", on: index === 0 },
      { label: "Uncensored", on: index === 3 },
    ],
    title: name,
  })),
  templates: ["Swap Background", "Make It Night", "Add Film Grain"].map((name) => ({
    detail: "Change template",
    fields: [
      f("Name", name),
      f("Change", `${name} while keeping the subject.`),
      f("Model", "Aurora XL"),
    ],
    id: name.toLowerCase().replaceAll(" ", "-"),
    title: name,
  })),
};
