// Presets: the account's saved drafts, Library items of kind "presets" whose data holds the model
// (and output) they were saved for and the parts chosen. A preset of every part replaces the draft;
// one of some parts sets only those and keeps the rest.
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "studio-web";
import { type LibraryEntry, libraryKeys, libraryQueries } from "studio-web/library";
import type { JSONValue } from "studio-web/types";

import { type Draft, emptyDraft, type Lora, type Reference, type Settings } from "./draft";
import { type Kind, object } from "./models";

export const presetParts = [
  { label: "Prompt", noun: "prompt", value: "prompt" },
  { label: "Negative", noun: "negative prompt", value: "negative" },
  { label: "Model & Settings", noun: "model and settings", value: "settings" },
  { label: "Size", noun: "size", value: "size" },
  { label: "LoRAs", noun: "LoRAs", value: "loras" },
  { label: "References", noun: "references", value: "references" },
] as const;
export type PresetPart = (typeof presetParts)[number]["value"];
export const defaultParts: PresetPart[] = ["prompt", "negative", "settings", "size", "loras"];

export type Preset = {
  id: string;
  name: string;
  version: number;
  data: Record<string, JSONValue>;
  /** The output it was saved for. */
  kind: Kind;
  /** The parts it holds, when only some. */
  parts?: PresetPart[];
  /** What it holds, shown when chosen ("Everything", "All but References", "Prompt · Size"). */
  detail: string;
};

const holds = (parts?: PresetPart[]) => {
  if (!parts) return "Everything";
  const [held, left] = [true, false].map((holding) =>
    presetParts.filter((part) => parts.includes(part.value) === holding).map((part) => part.label),
  );
  return left.length < held!.length ? `All but ${left.join(" · ")}` : held!.join(" · ");
};

/** Asks before a preset replaces the draft's parts it holds. */
export function replaceMessage(preset: Preset) {
  if (!preset.parts) return "Replace the current prompt and settings with this preset?";
  const nouns = presetParts
    .filter((part) => preset.parts?.includes(part.value))
    .map((part) => part.noun);
  const list = nouns.length > 1 ? `${nouns.slice(0, -1).join(", ")} and ${nouns.at(-1)}` : nouns[0];
  return `Replace the current ${list} with this preset? The rest stays as it is.`;
}

function toPreset(entry: LibraryEntry): Preset {
  const data = object(entry.data);
  const parts = Array.isArray(data.parts) ? (data.parts as PresetPart[]) : undefined;
  return {
    data,
    detail: holds(parts),
    id: entry.id,
    kind: data.kind === "video" ? "video" : "image",
    name: entry.name,
    ...(parts && { parts }),
    version: entry.version,
  };
}

const owned = new Set(["negative_prompt", "size"]);

/** The preset data for the draft's chosen parts; every part leaves `parts` out. */
export function presetData(
  draft: Draft,
  parts: PresetPart[] | undefined,
  model: string,
  family?: string,
) {
  const all = !parts;
  const has = (part: PresetPart) => all || parts.includes(part);
  const { negative_prompt, size } = draft.settings;
  const data: Record<string, JSONValue> = { kind: draft.kind, model };
  if (has("prompt") && draft.prompt.trim()) data.prompt = draft.prompt;
  if (has("negative") && negative_prompt) data.negative_prompt = negative_prompt;
  if (has("size") && size) data.size = size;
  if (has("settings"))
    for (const [key, value] of Object.entries(draft.settings))
      if (!owned.has(key) && value !== undefined) data[key] = value;
  if (has("loras") && draft.loras.length) data.loras = draft.loras;
  if (has("references") && draft.references.length) data.references = draft.references;
  if (parts) data.parts = parts;
  if (family && has("loras")) data.family = family;
  return data;
}

/** The draft a preset leaves: the whole draft, or `target` with the preset's parts in place. */
export function loadPreset(preset: Preset, target: Draft): Draft {
  const { data } = preset;
  const has = (part: PresetPart) => !preset.parts || preset.parts.includes(part);
  const base = preset.parts ? target : emptyDraft(preset.kind);
  const settings: Record<string, unknown> = preset.parts ? { ...target.settings } : {};
  if (has("settings")) {
    for (const key of Object.keys(settings)) if (!owned.has(key)) delete settings[key];
    for (const [key, value] of Object.entries(data))
      if (
        !["family", "kind", "loras", "model", "parts", "prompt", "references", ...owned].includes(
          key,
        )
      )
        settings[key] = value;
  }
  for (const [part, key] of [
    ["negative", "negative_prompt"],
    ["size", "size"],
  ] as const)
    if (has(part)) {
      if (data[key] === undefined) delete settings[key];
      else settings[key] = data[key];
    }
  return {
    ...base,
    compare: null,
    kind: preset.kind,
    loras: has("loras") ? ((data.loras as Lora[] | undefined) ?? []) : base.loras,
    model: has("settings") && typeof data.model === "string" ? data.model : base.model,
    parentId: undefined,
    action: undefined,
    preset: { id: preset.id, name: preset.name },
    prompt: has("prompt") ? (typeof data.prompt === "string" ? data.prompt : "") : base.prompt,
    references: has("references")
      ? ((data.references as Reference[] | undefined) ?? [])
      : base.references,
    settings: settings as Partial<Settings>,
  };
}

/** The account's presets, A–Z, loaded only once wanted. */
export function usePresets(enabled: boolean) {
  const list = useInfiniteQuery({ ...libraryQueries.items("presets"), enabled });
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = list;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  const records = (list.data?.pages ?? [])
    .flatMap((page) => page.items ?? [])
    .map(toPreset)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { error: list.error, isPending: list.isPending, isSuccess: list.isSuccess, records };
}

/** Saves, renames and deletes presets, reading the list back once each settles. */
export function usePresetChanges() {
  const client = useQueryClient();
  const settle = () => void client.invalidateQueries({ queryKey: libraryKeys.items("presets") });
  const put = useMutation({
    mutationFn: ({ data, id, name, version }: Pick<Preset, "data" | "id" | "name" | "version">) =>
      api.request("PUT /api/plugins/library/items/{kind}/{id...}", {
        body: { data, description: "", id, kind: "presets", name, uncensored: false, version },
        params: { id, kind: "presets" },
      }),
    onSettled: settle,
  });
  const remove = useMutation({
    mutationFn: (preset: Preset) =>
      api.request("DELETE /api/plugins/library/items/{kind}/{id...}", {
        params: { id: preset.id, kind: "presets" },
        query: { version: String(preset.version) },
      }),
    onSettled: settle,
  });
  return { put, remove };
}
