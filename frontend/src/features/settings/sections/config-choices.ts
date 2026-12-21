import { useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";

import type { HttpapiAppSetting } from "../../../api/types.gen";
import { modelName } from "../../../data/core";
import { chatQueries } from "../../../data/plugins/chat/queries";
import { gated } from "../../../queries/gate";
import { localModel, type MediaModel, useCloudModels, useModels } from "../../../queries/models";
import { hasPlugin, useMe } from "../../../queries/settings";
import { type Choice } from "../../../ui/select";

/** Reads `models:<kind>`, `models:cloud:<kind>` or `models:<kind>+cloud`. */
function modelSource(options: string) {
  const spec = options.slice("models:".length);
  const cloudOnly = spec.startsWith("cloud:");
  return {
    kind: spec.replace("cloud:", "").replace("+cloud", ""),
    local: !cloudOnly,
    cloud: cloudOnly || spec.endsWith("+cloud"),
  };
}

const zones = () =>
  Intl.supportedValuesOf("timeZone").map((z) => ({
    value: z,
    label: z.replaceAll("_", " "),
  }));

/**
 * Each setting's choices by key, for the settings that name a source; its current values stay choosable.
 * `models` holds the model settings' choices as model pickers list them; `unavailable` the keys whose
 * cloud models the gateway couldn't list.
 */
export function useSettingChoices(list: () => HttpapiAppSetting[]) {
  const me = useMe();
  const models = useModels();
  const cloudModels = useCloudModels();
  const chatModels = useQuery(() => ({
    ...gated(chatQueries.models(), hasPlugin(me, "chat"), { data: [] }),
    select: (r: { data?: unknown[] | null }) =>
      (r.data ?? []) as {
        id: string;
        name?: string;
        cloud?: boolean;
        capabilities?: { image?: boolean };
      }[],
  }));
  // One map for every row, rebuilt only when a setting or a model list changes.
  return createMemo(() => {
    const byName = (a: MediaModel, b: MediaModel) => a.name.localeCompare(b.name);
    const local = (kind: string): MediaModel[] =>
      (models.data ?? [])
        .filter(({ capabilities }) =>
          kind === "vision"
            ? capabilities.kind === "chat" && capabilities.vision
            : capabilities.kind === kind,
        )
        .map(localModel)
        .toSorted(byName);
    const cloud = (id: string, name: string, caps: MediaModel["caps"]): MediaModel => ({
      id,
      name: name || modelName(id),
      state: "resident",
      cloud: true,
      family: "Cloud",
      caps,
    });
    const remote = (kind: string): MediaModel[] =>
      (kind === "image" || kind === "video"
        ? (cloudModels.isSuccess ? (cloudModels.data ?? []) : []).flatMap((m) =>
            m.kind === kind
              ? [
                  {
                    ...cloud(m.id, m.name, m.capabilities),
                    qualities: m.qualities,
                    resolutions: m.resolutions,
                  },
                ]
              : [],
          )
        : (chatModels.data ?? []).flatMap((m) =>
            m.cloud && (kind === "chat" || m.capabilities?.image)
              ? [cloud(m.id, m.name ?? "", { kind: "chat" })]
              : [],
          )
      ).toSorted(byName);
    const choices = new Map<string, Choice[]>();
    const offers = new Map<string, MediaModel[]>();
    const unavailable = new Set<string>();
    for (const s of list()) {
      if (!s.options) continue;
      const current = [s.value].flat().filter((v): v is string => typeof v === "string");
      if (s.options.startsWith("models:")) {
        const source = modelSource(s.options);
        if (source.cloud && cloudModels.isError && ["image", "video"].includes(source.kind))
          unavailable.add(s.key);
        const offered = [
          ...(source.local ? local(source.kind) : []),
          ...(source.cloud ? remote(source.kind) : []),
        ];
        // A model chosen outside the offered kind still lists, by name, as pickers show it.
        for (const v of current)
          if (!offered.some((m) => m.id === v)) {
            const known = models.data?.find((m) => m.id === v);
            offered.push({
              id: v,
              name: known?.name ?? chatModels.data?.find((m) => m.id === v)?.name ?? modelName(v),
              state: known?.state ?? "",
              cloud: !known,
              family: known ? (known.familyName ?? "Other") : "Cloud",
              caps: known?.capabilities ?? { kind: source.kind },
            });
          }
        offers.set(s.key, offered);
        choices.set(
          s.key,
          offered.map((m) => ({ value: m.id, label: m.name })),
        );
        continue;
      }
      const offered =
        s.options === "timezone"
          ? zones()
          : s.options.startsWith("values:")
            ? s.options
                .slice("values:".length)
                .split(",")
                .map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }))
            : [];
      for (const v of current)
        if (!offered.some((c) => c.value === v)) offered.push({ value: v, label: v });
      choices.set(s.key, offered);
    }
    return { choices, models: offers, unavailable };
  });
}
