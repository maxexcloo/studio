// The composer's server data besides its models (data/models.ts): what the account may use, LoRAs,
// reference images, recent prompts and the run estimate. Account events refresh each list;
// nothing refetches on a timer.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, queries, useStudioEvent } from "studio-web";
import { libraryQueries } from "studio-web/library";
import type { JSONValue } from "studio-web/types";

import { object } from "./models";
import { useSettled } from "./settled";

/** The account's enabled plugins and features, which decide what the composer offers. */
export function useAccess() {
  const me = useQuery(queries.me()).data;
  return {
    assistant: Boolean(me?.access.features?.promptAssistant && me.enabledPlugins?.includes("chat")),
    characters: Boolean(me?.access.features?.characters && me.enabledPlugins?.includes("library")),
    /** Taste's prompt proposals: a chat model writes them from the account's ratings. */
    inspiration: Boolean(
      me?.access.features?.promptAssistant && me.enabledPlugins?.includes("taste"),
    ),
    compare: Boolean(me?.enabledPlugins?.includes("compare")),
    cloud: Boolean(me?.access.features?.cloudModels && me.enabledPlugins?.includes("cloud")),
    library: Boolean(me?.enabledPlugins?.includes("library")),
    loras: Boolean(me?.access.features?.loras && me.enabledPlugins?.includes("library")),
  };
}

const keys = {
  prompts: ["compose", "prompts"],
  references: ["compose", "references"],
};

/** The LoRAs Radiance offers a model, and whether that list has arrived (ready). */
export function useLoraList(model: string | undefined) {
  const { loras } = useAccess();
  const list = useQuery({ ...libraryQueries.loras(model ?? ""), enabled: loras && Boolean(model) });
  const data = object(list.data ?? null).data;
  const ids = Array.isArray(data)
    ? data.map((each) => String(object(each).id)).filter(Boolean)
    : [];
  return { ids, ready: list.isSuccess };
}

export const useLoras = (model: string | undefined) => useLoraList(model).ids;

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

/** Recent prompts, pinned first, with pin, forget and clear; prompt events refresh the list. */
export function usePrompts() {
  const client = useQueryClient();
  const refresh = () => void client.invalidateQueries({ queryKey: keys.prompts });
  useStudioEvent("prompt.changed", refresh);
  useStudioEvent("prompt.removed", refresh);
  const list =
    useQuery({
      queryFn: ({ signal }) => api.request("GET /api/prompts", { signal }),
      queryKey: keys.prompts,
    }).data ?? [];
  const pin = useMutation({
    mutationFn: ({ id, pinned }: { id: number; pinned: boolean }) =>
      api.request("PATCH /api/prompts/{id}", { body: { pinned }, params: { id: String(id) } }),
    onSettled: refresh,
  });
  const forget = useMutation({
    mutationFn: (id: number) =>
      api.request("DELETE /api/prompts/{id}", { params: { id: String(id) } }),
    onSettled: refresh,
  });
  const clear = useMutation({
    mutationFn: () => api.request("DELETE /api/prompts"),
    onSettled: refresh,
  });
  return { clear, forget, list, pin };
}

/** A job as `POST /api/jobs` takes it; cloud models run as `cloud.image` or `cloud.video`. */
export type JobBody = { kind: string; model: string; request: Record<string, JSONValue> };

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

/**
 * Why Studio would refuse the run as set, such as a reference it can't use or a daily limit, from
 * `POST /api/jobs/check` once the settings settle; undefined while it would run.
 */
export function useBlocker(body: JobBody | undefined) {
  const settled = useSettled(body, 400);
  const checked = useQuery({
    enabled: Boolean(settled?.model && settled.request.prompt),
    queryFn: ({ signal }) => api.request("POST /api/jobs/check", { body: settled!, signal }),
    queryKey: ["compose", "check", settled],
    retry: false,
  }).data;
  return checked?.problems?.map((problem) => problem.message).join(" ") || undefined;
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
