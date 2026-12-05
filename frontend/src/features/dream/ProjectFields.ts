// A Dream project's fields as people read and edit them, and the saves that keep the list and the
// open project in step. Saving sends the version it was loaded at, so a change made elsewhere since
// is refused rather than overwritten; events refresh the rest.
import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, dreamKeys } from "studio-web";
import type { DreamConstraints, DreamProject, DreamProjectInput } from "studio-web/types";

import { sizeLabel } from "../generation/composer/size";

export type { DreamProject, DreamProjectInput };

export const blankProject: DreamProjectInput = {
  brief: { description: "", styles: "", avoid: "" },
  constraints: {},
  enabled: true,
  name: "",
};

export const inputOf = (project: DreamProject): DreamProjectInput => ({
  animationTheme: project.animationTheme,
  brief: project.brief,
  constraints: project.constraints,
  enabled: project.enabled,
  favoured: project.favoured,
  localTaste: project.localTaste,
  name: project.name,
  person: project.person,
  version: project.version,
});

/** Limits the backend keeps to (internal/plugins/dream/projects.go). */
export const maxName = 100;
export const maxNames = 20;
export const maxReason = 200;

export type BriefText = "description" | "styles" | "avoid";
/** The brief's text fields: key, label, what it holds and its length limit. */
export const briefFields = [
  ["description", "Brief", "What the work shows, the people's looks and any standing rules.", 8192],
  ["styles", "Style", "How it looks: medium, light, mood.", 2048],
  ["avoid", "Avoid", "What prompts must never name, separated by commas.", 2048],
] as const satisfies [BriefText, string, string, number][];
export const briefLabel = (key: string) => briefFields.find(([field]) => field === key)?.[1] ?? key;

export const rangeFields = [
  ["cfg", "CFG"],
  ["count", "Count"],
  ["seconds", "Seconds"],
  ["steps", "Steps"],
] as const;
export const aspectLabels: Record<string, string> = {
  landscape: "Landscape",
  portrait: "Portrait",
  square: "Square",
};

/** A Radiance size as its aspect and resolution read, for images or videos. */
export const resolutionLabel = (size: string) => {
  const image = sizeLabel(size, "image");
  return image.includes("·") ? image : sizeLabel(size, "video");
};

/** The limits a project sets, as badges: models, LoRAs, aspects, sizes, transparency, ranges. */
export function constraintBadges(c: DreamConstraints, modelName: (id: string) => string) {
  const range = ([key, label]: (typeof rangeFields)[number]) => {
    const { min, max } = c.ranges?.[key] ?? {};
    if (min === undefined && max === undefined) return [];
    return [
      `${label} ${min === undefined ? `≤ ${max}` : max === undefined ? `≥ ${min}` : `${min}–${max}`}`,
    ];
  };
  return [
    ...(c.models ?? []).map(modelName),
    ...(c.noLoras ? ["No LoRAs"] : (c.loras ?? []).map((name) => `LoRA ${name}`)),
    ...(c.aspects ?? []).map((aspect) => aspectLabels[aspect] ?? aspect),
    ...(c.resolutions ?? []).map(resolutionLabel),
    ...(c.transparent === undefined ? [] : [c.transparent ? "Transparent" : "Opaque"]),
    ...rangeFields.flatMap(range),
  ];
}

/** Puts a saved project in the list and the open project's caches. */
export function patchProject(client: QueryClient, project: DreamProject) {
  client.setQueryData(dreamKeys.project(project.id), project);
  client.setQueryData<{ projects: DreamProject[] | null }>(dreamKeys.projects, (data) =>
    data?.projects
      ? { projects: data.projects.map((each) => (each.id === project.id ? project : each)) }
      : data,
  );
}

export const projectParams = (id: number) => ({ id: String(id) });

/** Saves a project's input: a new one without `id`. */
export function useSaveProject(id?: number) {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: (input: DreamProjectInput) =>
      id
        ? api.request("PUT /api/plugins/dream/projects/{id}", {
            params: projectParams(id),
            body: input,
          })
        : api.request("POST /api/plugins/dream/projects", { body: input }),
    onSuccess: (project) => patchProject(client, project),
  });
}

/** A project's on/off settings, shown at once and put back if the save fails. */
export function useProjectSwitch(project: DreamProject) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (change: Partial<Pick<DreamProject, "enabled" | "favoured" | "localTaste">>) =>
      api.request("PUT /api/plugins/dream/projects/{id}", {
        params: projectParams(project.id),
        body: { ...inputOf(project), ...change },
      }),
    onMutate: (change) => patchProject(client, { ...project, ...change }),
    onError: () => patchProject(client, project),
    onSuccess: (saved) => patchProject(client, saved),
  });
}
