import { useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";

import type { HttpapiAppSetting } from "../../../api/types.gen";
import { modelName } from "../../../data/core";
import { chatQueries } from "../../../data/plugins/chat/queries";
import { gated } from "../../../queries/gate";
import { useCloudModels, useModels } from "../../../queries/models";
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
 * `unavailable` holds the keys whose cloud models the gateway couldn't list.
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
    const byLabel = (a: Choice, b: Choice) => a.label.localeCompare(b.label);
    const local = (kind: string): Choice[] =>
      (models.data ?? [])
        .flatMap(({ capabilities, id, name }) => {
          const fits =
            kind === "vision"
              ? capabilities.kind === "chat" && capabilities.vision
              : capabilities.kind === kind;
          return fits ? [{ value: id, label: name }] : [];
        })
        .toSorted(byLabel);
    const remote = (kind: string): Choice[] =>
      (kind === "image" || kind === "video"
        ? (cloudModels.isSuccess ? cloudModels.data : []).flatMap((m) => {
            const model = m as { id?: string; kind?: string };
            return model.id && model.kind === kind
              ? [{ value: model.id, label: modelName(model.id) }]
              : [];
          })
        : (chatModels.data ?? []).flatMap((m) =>
            m.cloud && (kind === "chat" || m.capabilities?.image)
              ? [{ value: m.id, label: m.name ?? modelName(m.id) }]
              : [],
          )
      ).toSorted(byLabel);
    const choices = new Map<string, Choice[]>();
    const unavailable = new Set<string>();
    for (const s of list()) {
      if (!s.options) continue;
      let offered: Choice[] = [];
      if (s.options === "timezone") offered = zones();
      else if (s.options.startsWith("values:"))
        offered = s.options
          .slice("values:".length)
          .split(",")
          .map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }));
      else if (s.options.startsWith("models:")) {
        const source = modelSource(s.options);
        if (source.cloud && cloudModels.isError && ["image", "video"].includes(source.kind))
          unavailable.add(s.key);
        offered = [
          ...(source.local ? local(source.kind) : []),
          ...(source.cloud ? remote(source.kind) : []),
        ];
      }
      // A model chosen outside the offered kind still reads as its name, as pickers show it.
      const named = (v: string) =>
        !s.options?.startsWith("models:")
          ? v
          : (models.data?.find((m) => m.id === v)?.name ??
            chatModels.data?.find((m) => m.id === v)?.name ??
            modelName(v));
      for (const v of [s.value].flat())
        if (typeof v === "string" && !offered.some((c) => c.value === v))
          offered.push({ value: v, label: named(v) });
      choices.set(s.key, offered);
    }
    return { choices, unavailable };
  });
}
