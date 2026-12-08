// The choices Settings › Configuration offers for a setting, from the source its registry entry
// names (`options`): IANA time zones, or Radiance's and the cloud's models of a kind.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { queries } from "studio-web";
import { chatQueries } from "studio-web/chat";
import { cloudQueries } from "studio-web/cloud";
import type { HttpapiAppSetting as Setting } from "studio-web/types";

import { usePlugin } from "../auth/AccountGate";
import { modelName, object } from "../generation/composer/models";

export type Choice = { value: string; label: string; group: string };

/** Reads `models:<kind>`, `models:cloud:<kind>` or `models:<kind>+cloud`. */
export function modelSource(options: string) {
  const spec = options.slice("models:".length);
  const cloudOnly = spec.startsWith("cloud:");
  const kind = spec.replace("cloud:", "").replace("+cloud", "");
  return { kind, local: !cloudOnly, cloud: cloudOnly || spec.endsWith("+cloud") };
}

const zones = () =>
  Intl.supportedValuesOf("timeZone").map((zone) => ({
    value: zone,
    label: zone.replaceAll("_", " "),
    group: zone.split("/")[0]!,
  }));

/**
 * Each setting's choices by key, for the settings that name a source; the setting's current values
 * stay choosable while their model is unavailable.
 */
export function useSettingChoices(list: Setting[]) {
  const sources = list.map((s) => s.options ?? "");
  const wantsModels = sources.some((source) => source.startsWith("models:"));
  const wantsCloud = sources.some((source) => source.includes("cloud"));
  const cloud = usePlugin("cloud") && wantsCloud;
  const chat = usePlugin("chat") && wantsCloud;
  const models = useQuery({ ...queries.models(), enabled: wantsModels }).data?.data;
  const cloudModels = useQuery({ ...cloudQueries.models(), enabled: cloud }).data?.data;
  const chatModels = useQuery({ ...chatQueries.models(), enabled: chat }).data?.data;
  return useMemo(() => {
    const local = (kind: string): Choice[] =>
      (models ?? []).flatMap(({ capabilities, card, id, name }) => {
        const raw = object(card);
        const reads = object(raw.capabilities).image === true;
        const fits =
          !raw.parent &&
          (kind === "vision" ? capabilities.kind === "chat" && reads : capabilities.kind === kind);
        return fits ? [{ value: id, label: name, group: "Radiance" }] : [];
      });
    const remote = (kind: string): Choice[] => {
      if (kind === "image" || kind === "video")
        return (cloudModels ?? []).flatMap((model) =>
          model?.id && model.kind === `cloud.${kind}`
            ? [{ value: model.id, label: modelName(model.id), group: "Cloud" }]
            : [],
        );
      return (chatModels ?? []).flatMap((entry) => {
        const model = object(entry);
        const fits =
          model.cloud === true && (kind === "chat" || object(model.capabilities).image === true);
        return fits && typeof model.id === "string"
          ? [{ value: model.id, label: String(model.name ?? model.id), group: "Cloud" }]
          : [];
      });
    };
    const choices = new Map<string, Choice[]>();
    for (const setting of list) {
      const options = setting.options;
      if (!options) continue;
      let offered: Choice[] = [];
      if (options === "timezone") offered = zones();
      else if (options.startsWith("models:")) {
        const source = modelSource(options);
        offered = [
          ...(source.local ? local(source.kind) : []),
          ...(source.cloud ? remote(source.kind) : []),
        ];
      }
      const current = [setting.value].flat().filter((v): v is string => typeof v === "string");
      for (const value of current)
        if (!offered.some((choice) => choice.value === value))
          offered.push({ value, label: value, group: "Unavailable" });
      choices.set(setting.key, offered);
    }
    return choices;
  }, [list, models, cloudModels, chatModels]);
}
