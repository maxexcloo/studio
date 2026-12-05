// The composer's server data: generation models (Radiance cards joined with Library defaults and
// presets), LoRAs, reference images, recent prompts and the run estimate. Account events refresh
// each list; nothing refetches on a timer.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, queries, useStudioEvent } from "studio-web";
import type { JSONValue, LibraryEntry } from "studio-web/types";

import type { Tone } from "@/ui/types";

export type Kind = "image" | "video";
type Card = { [key: string]: JSONValue };

/** A generation model as the composer offers it (user-facing text calls profiles models). */
export type Profile = {
  audio: boolean;
  /** Settings the Library sets for this model; the request sends them unless changed. */
  defaults: Record<string, JSONValue>;
  /** Whether the model edits a reference image (Radiance's image_edit). */
  edit: boolean;
  id: string;
  kind: Kind;
  name: string;
  presets: LibraryEntry[];
  /** Reference images a request may carry. */
  references: number;
  samplers: string[];
  status: string;
  tone: Tone;
};

/** Radiance's model states: a resident model runs at once, a cold one loads on first use. */
const STATES: Record<string, [string, Tone]> = {
  closing: ["Unloading", "warn"],
  cold: ["Loads on Use", "warn"],
  failed: ["Failed", "bad"],
  loading: ["Loading", "warn"],
  parked: ["Parked", "bad"],
  resident: ["Ready", "ok"],
};

const object = (value: JSONValue | undefined): Card =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** The account's enabled plugins and features, which decide what the composer offers. */
export function useAccess() {
  const me = useQuery(queries.me()).data;
  return {
    assistant: Boolean(me?.access.features?.promptAssistant && me.enabledPlugins?.includes("chat")),
    library: Boolean(me?.enabledPlugins?.includes("library")),
    loras: Boolean(me?.access.features?.loras && me.enabledPlugins?.includes("library")),
  };
}

const keys = {
  library: ["compose", "library-models"],
  loras: (model: string) => ["compose", "loras", model],
  prompts: ["compose", "prompts"],
  references: ["compose", "references"],
};

/** Generation models with their status, Library name, defaults and presets. */
export function useProfiles() {
  const { library } = useAccess();
  const models = useQuery(queries.models());
  const entries = useQuery({
    enabled: library,
    queryFn: ({ signal }) => api.request("GET /api/plugins/library/models", { signal }),
    queryKey: keys.library,
  });
  const client = useQueryClient();
  useStudioEvent(
    "library.item.saved",
    () => void client.invalidateQueries({ queryKey: keys.library }),
  );
  useStudioEvent(
    "library.item.deleted",
    () => void client.invalidateQueries({ queryKey: keys.library }),
  );
  const rows = new Map(
    (entries.data?.data ?? []).map((row) => [String(object(row.model).id), row] as const),
  );
  const profiles: Profile[] = (models.data?.data ?? []).flatMap(({ capabilities, card, id }) => {
    const raw = object(card);
    // Adapters (base:adapter cards) are LoRAs, not models.
    if (raw.parent || (capabilities.kind !== "image" && capabilities.kind !== "video")) return [];
    const row = rows.get(id);
    const [status, tone] = STATES[String(raw.state)] ?? ["Unknown", "warn"];
    const caps = object(raw.capabilities);
    const edit = capabilities.kind === "image" && caps.image_edit === true;
    return [
      {
        audio: Boolean(capabilities.audio),
        defaults: object(object(row?.preset?.data).defaults),
        edit,
        id,
        kind: capabilities.kind,
        name: row?.preset?.name || id,
        presets: row?.presets ?? [],
        // Radiance's card states no image reference count; Studio's queue takes up to four.
        references: capabilities.kind === "video" ? (capabilities.references ?? 0) : edit ? 4 : 0,
        samplers: capabilities.samplers ?? [],
        status,
        tone,
      },
    ];
  });
  return { ...models, profiles };
}

/** The first chat model, which writes for the prompt assistant. */
export function useChatModel() {
  const models = useQuery(queries.models()).data?.data ?? [];
  return models.find(({ card }) => object(object(card).capabilities).chat === true)?.id;
}

export function useLoras(model: string | undefined) {
  const { loras } = useAccess();
  const list = useQuery({
    enabled: loras && Boolean(model),
    queryFn: ({ signal }) =>
      api.request("GET /api/plugins/library/loras", { query: { model }, signal }),
    queryKey: keys.loras(model ?? ""),
  });
  const data = object(list.data ?? null).data;
  return Array.isArray(data) ? data.map((each) => String(object(each).id)).filter(Boolean) : [];
}

export function useReferences() {
  const client = useQueryClient();
  useStudioEvent(
    "reference.saved",
    () => void client.invalidateQueries({ queryKey: keys.references }),
  );
  useStudioEvent(
    "reference.deleted",
    () => void client.invalidateQueries({ queryKey: keys.references }),
  );
  return (
    useQuery({
      queryFn: ({ signal }) => api.request("GET /api/reference-assets", { signal }),
      queryKey: keys.references,
    }).data?.items ?? []
  );
}

export function usePrompts() {
  const client = useQueryClient();
  const refresh = () => void client.invalidateQueries({ queryKey: keys.prompts });
  useStudioEvent("prompt.changed", refresh);
  useStudioEvent("prompt.removed", refresh);
  return (
    useQuery({
      queryFn: ({ signal }) => api.request("GET /api/prompts", { signal }),
      queryKey: keys.prompts,
    }).data ?? []
  );
}

/** A value that settles once it stops changing for a moment, such as settings for an estimate. */
function useSettled<T>(value: T, ms: number) {
  const [settled, setSettled] = useState(value);
  const text = JSON.stringify(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(JSON.parse(text) as T), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return settled;
}

export type JobBody = { kind: Kind; model: string; request: Record<string, JSONValue> };

/** "≈ 25 s" from the account's recent runs of this model, or nothing before the first one. */
export function useEstimate(body: JobBody | undefined) {
  const settled = useSettled(body, 400);
  const estimate = useQuery({
    enabled: Boolean(settled?.model),
    queryFn: ({ signal }) => api.request("POST /api/estimate", { body: settled!, signal }),
    queryKey: ["compose", "estimate", settled],
    retry: false,
  }).data;
  if (!estimate) return undefined;
  const parts = [];
  if (estimate.seconds !== undefined) {
    const s = estimate.seconds;
    parts.push(s < 60 ? `≈ ${Math.max(1, Math.round(s))} s` : `≈ ${Math.round(s / 60)} min`);
  }
  if (estimate.credits) parts.push(`${estimate.credits} Credits`);
  return parts.join(" · ") || undefined;
}

/** Saves the settings as one of the user's Library presets for this model. */
export async function savePreset(name: string, model: string, settings: Record<string, JSONValue>) {
  const id = `${model}-${Date.now().toString(36)}`;
  await api.request("PUT /api/plugins/library/items/{kind}/{id...}", {
    body: {
      data: { ...settings, model },
      description: "",
      id,
      kind: "presets",
      name,
      uncensored: false,
      version: 0,
    },
    params: { id, kind: "presets" },
  });
}
