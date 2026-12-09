// The React app's model hooks over Studio's model list, its Library records and the cloud
// plugin's models. Account and model events refresh the lists; nothing refetches on a timer.
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { useAccess } from "./access.ts";
import { composerQueries } from "./cache/composer.ts";
import { queries } from "./cache/queries.ts";
import {
  modelGroups,
  modelName,
  modelState,
  object,
  preferred,
  type Profile,
  visionModel,
} from "./models.ts";
import { cloudQueries } from "./plugins/cloud/queries.ts";
import { libraryQueries } from "./plugins/library/queries.ts";

/** A model's name everywhere Studio shows one: Studio's name for it, else one read from its ID. */
export function useModelName() {
  const models = useQuery(queries.models()).data?.data;
  const names = useMemo(
    () => new Map((models ?? []).map(({ id, name }) => [id, name] as const)),
    [models],
  );
  return useCallback((id: string) => names.get(id) || modelName(id), [names]);
}

/** The cloud plugin's day of use against the account's limit, which `cloud.quota` keeps current. */
export function useCloudUsage(enabled: boolean) {
  return useQuery({ ...cloudQueries.usage(), enabled }).data;
}

/** The local model each cloud kind runs on when the cloud refuses work or the limit is used. */
export function useCloudFallbacks(enabled: boolean) {
  return useQuery({ ...cloudQueries.fallbacks(), enabled }).data?.data;
}

function useCloudModels(enabled: boolean): Profile[] {
  const list = useQuery({ ...cloudQueries.models(), enabled }).data?.data;
  return useMemo(
    () =>
      (list ?? []).flatMap((model) => {
        const kind = model?.kind?.replace("cloud.", "");
        if (!model?.id || (kind !== "image" && kind !== "video")) return [];
        return [
          {
            audio: false,
            cloud: true,
            color: "green",
            defaults: {},
            edit: false,
            frames: { end: false, start: false },
            group: "Cloud",
            id: model.id,
            inpaint: false,
            kind,
            name: modelName(model.id),
            negative: false,
            ...(model.qualities?.length && { qualities: model.qualities }),
            references: 0,
            samplers: [],
            status: "Cloud",
            unknown: false,
            videoReferences: 0,
          },
        ];
      }),
    [list],
  );
}

/** Every generation model with its state, name, family and defaults, in picker order. */
export function useProfiles() {
  const access = useAccess();
  const models = useQuery(queries.models());
  // The Library plugin's events refresh its records.
  const library = useQuery({ ...libraryQueries.models(), enabled: access.library });
  const clouds = useCloudModels(access.cloud);
  const profiles = useMemo(() => {
    // Library lists every Radiance model; one with a preset has a record.
    const records = new Map(
      (library.data?.data ?? []).flatMap((row) =>
        row.preset
          ? [[String(object(row.model).id), object(object(row.preset.data).defaults)] as const]
          : [],
      ),
    );
    const local: Profile[] = (models.data?.data ?? []).flatMap(
      ({ capabilities: can, family, familyName, id, name, state }) => {
        const kind = can.kind;
        if (kind !== "image" && kind !== "video" && kind !== "unknown") return [];
        const [status, group, color] = modelState(state);
        return [
          {
            audio: Boolean(can.audio),
            cloud: false,
            build: !records.has(id),
            color,
            defaults: records.get(id) ?? {},
            edit: Boolean(can.edit),
            family,
            familyName,
            fixedSteps: can.fixedSteps,
            frames: { end: Boolean(can.endFrame), start: Boolean(can.startFrame) },
            group,
            id,
            inpaint: Boolean(can.inpaint),
            kind,
            length: can.length,
            loras: Boolean(can.loras),
            maxPixels: can.maxPixels,
            name,
            negative: Boolean(can.negative),
            references: can.references ?? 0,
            samplers: can.samplers ?? [],
            sizeMultiple: can.sizeMultiple,
            status,
            transparent: Boolean(can.transparent),
            unknown: kind === "unknown",
            videoReferences: can.videoReferences ?? 0,
          },
        ];
      },
    );
    const order = (profile: Profile) => modelGroups.indexOf(profile.group);
    return [...local, ...clouds].sort(
      (a, b) => order(a) - order(b) || a.name.localeCompare(b.name),
    );
  }, [models.data, library.data, clouds]);
  return { error: models.error, isPending: models.isPending, profiles };
}

/** The model that writes text: Settings › Defaults' Default Text Model, else the first chat model. */
export function useChatModel() {
  const models = useQuery(queries.models()).data?.data ?? [];
  const chosen = useQuery(composerQueries.work()).data?.textModel;
  return preferred(
    models.filter(({ capabilities }) => capabilities.kind === "chat"),
    chosen,
  )?.id;
}

export function useVisionModel() {
  return visionModel(useQuery(queries.models()).data?.data);
}

/** Names a family as Studio's models do ("krea2" reads "Krea 2"), else by its identifier. */
export function useFamilyLabel() {
  const models = useQuery(queries.models()).data?.data;
  const names = new Map(
    (models ?? []).flatMap(({ family, familyName }) =>
      family && familyName ? [[family, familyName] as const] : [],
    ),
  );
  return (family: string) => names.get(family) ?? family;
}
