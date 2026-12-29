import { useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";

import type { PluginAppSetting } from "../../../api/types.gen";
import { assistantQueries } from "../../../data/core";
import { byName } from "../../../lib/sort";
import { ready } from "../../../queries/client";
import { useLibraryItems } from "../../../queries/library";
import {
  answered,
  cloudQueries,
  localModel,
  type MediaModel,
  useCloud,
  useCloudModels,
  useModels,
} from "../../../queries/models";
import { type Choice } from "../../../ui/select";
import { presetLabel, presetName } from "../../chat/presets";
import { keyTitle } from "../form";

/** A cloud model as model pickers list it. */
const cloudModel = (id: string, name: string, caps: MediaModel["caps"]): MediaModel => ({
  id,
  name: name || id,
  state: "resident",
  cloud: true,
  family: "Cloud",
  caps,
});

/** Radiance's chat models and the cloud's, as model pickers list them; `vision` keeps those that read images. */
export function useChatModelLists() {
  const models = useModels();
  const cards = useQuery(() => ({
    ...assistantQueries.models(),
    select: (r: { data?: unknown[] | null }) =>
      (r.data ?? []) as {
        id: string;
        name?: string;
        cloud?: boolean;
        unreviewed?: boolean;
        disabled?: boolean;
        preset?: { model: string; everyone: boolean };
        capabilities?: { image?: boolean };
      }[],
  }));
  const local = (vision = false): MediaModel[] =>
    answered(models)
      .filter((m) => m.capabilities.kind === "chat" && (!vision || m.capabilities.vision))
      .map(localModel)
      .toSorted(byName);
  const cloud = (vision = false): MediaModel[] =>
    (ready(cards) ?? [])
      .flatMap((m) =>
        m.cloud && !m.preset && (!vision || m.capabilities?.image)
          ? [
              {
                ...cloudModel(m.id, m.name ?? "", {
                  kind: "chat",
                  vision: m.capabilities?.image,
                }),
                unreviewed: m.unreviewed,
                disabled: m.disabled,
              },
            ]
          : [],
      )
      .toSorted(byName);
  return {
    local,
    cloud,
    /** The presets of `list`'s models, each beside its model and named with it: everyone's, and with `own` the account's. */
    presets: (list: MediaModel[], own = false): MediaModel[] =>
      (ready(cards) ?? []).flatMap((m) => {
        const model =
          m.preset && (own || m.preset.everyone) && list.find((x) => x.id === m.preset!.model);
        return model
          ? [
              {
                ...model,
                id: m.id,
                name: presetLabel(m.name ?? presetName(m.id) ?? m.id, model.name),
                comesTo: model.id,
              },
            ]
          : [];
      }),
    name: (id: string) => ready(cards)?.find((m) => m.id === id)?.name ?? presetName(id),
  };
}

/** Reads `models:<kind>`, `models:cloud:<kind>` or `models:<kind>[+<kind>]+cloud`. */
function modelSource(options: string) {
  const spec = options.slice("models:".length);
  const cloudOnly = spec.startsWith("cloud:");
  const parts = spec.replace("cloud:", "").split("+");
  return {
    kinds: parts.filter((p) => p !== "cloud"),
    local: !cloudOnly,
    cloud: cloudOnly || parts.includes("cloud"),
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
export function useSettingChoices(list: () => PluginAppSetting[]) {
  const models = useModels();
  const cloudModels = useCloudModels();
  const libraryModels = useLibraryItems(() => "models");
  const embedders = useCloud(cloudQueries.embedders, { data: null });
  const chat = useChatModelLists();
  // One map for every row, rebuilt only when a setting or a model list changes.
  return createMemo(() => {
    const local = (kind: string): MediaModel[] =>
      kind === "chat" || kind === "vision"
        ? chat.local(kind === "vision")
        : answered(models)
            .filter((m) => m.capabilities.kind === kind)
            .map(localModel)
            .toSorted(byName);
    const remote = (kind: string): MediaModel[] =>
      kind === "image" || kind === "video"
        ? (cloudModels.isSuccess ? (cloudModels.data ?? []) : [])
            .flatMap((m) =>
              m.kind === kind
                ? [
                    {
                      ...cloudModel(m.id, m.name, m.capabilities),
                      qualities: m.qualities,
                      resolutions: m.resolutions,
                      unreviewed: m.unreviewed,
                      disabled: m.disabled,
                    },
                  ]
                : [],
            )
            .toSorted(byName)
        : kind === "embedding"
          ? (ready(embedders)?.data ?? [])
              .map((m) => cloudModel(m.id, m.name, { kind }))
              .toSorted(byName)
          : chat.cloud(kind !== "chat");
    const choices = new Map<string, Choice[]>();
    const offers = new Map<string, MediaModel[]>();
    const unavailable = new Set<string>();
    for (const s of list()) {
      if (!s.options) continue;
      const current = [s.value].flat().filter((v): v is string => typeof v === "string");
      if (s.options.startsWith("models:")) {
        const source = modelSource(s.options);
        if (
          source.cloud &&
          cloudModels.isError &&
          source.kinds.some((k) => ["image", "video"].includes(k))
        )
          unavailable.add(s.key);
        if (source.kinds.includes("embedding") && embedders.isError) unavailable.add(s.key);
        // Fast and Quality are chosen among their own class, and the cloud's, which name none.
        const speed = /^models\.(?:image|video)-(\w+)$/.exec(s.key)?.[1];
        const offered = source.kinds
          .flatMap((kind) => [
            ...(source.local ? local(kind) : []),
            ...(source.cloud ? remote(kind) : []),
          ])
          .filter((m) => !speed || m.cloud || m.caps.speed === speed || current.includes(m.id));
        if (source.kinds.includes("chat")) offered.push(...chat.presets(offered));
        // A model chosen outside the offered kind still lists, by name, as pickers show it.
        for (const v of current)
          if (!offered.some((m) => m.id === v)) {
            const known = answered(models).find((m) => m.id === v);
            const libName = libraryModels.data?.find((m) => m.id === v)?.name;
            offered.push({
              id: v,
              name: known?.name ?? libName ?? chat.name(v) ?? v,
              state: known?.state ?? "",
              cloud: !known,
              family: known ? (known.familyName ?? "Other") : "Cloud",
              caps: known?.capabilities ?? {
                kind: source.kinds.find((k) => v.includes(`-${k}`)) ?? source.kinds[0],
              },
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
                .map((v) => ({ value: v, label: keyTitle([v]) }))
            : [];
      for (const v of current)
        if (!offered.some((c) => c.value === v)) offered.push({ value: v, label: v });
      choices.set(s.key, offered);
    }
    return { choices, models: offers, unavailable };
  });
}
