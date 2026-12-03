import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";

import type {
  DreamLimit,
  DreamOverride,
  DreamSettings,
  DreamTiming,
} from "../../../../shared/dream";
import { usageStatisticsSetting } from "../../../../shared/usage-statistics";
import { api, post } from "../../api";
import { modelsQuery } from "../generation/GenerationProvider";
import { assistantQuery } from "../generation/PromptAssistant";
import { preferencesQuery } from "./accountPreferences";

interface Source {
  source: "default" | "studio" | "deployment";
  locked: boolean;
}
export type Setting = Source & { key: string; configured: string; effective: string };
export type Flag = Source & { key: string; label: string; description: string; value: boolean };
interface WorkValues {
  dreamImageBackend: "local" | "cloud";
  dreamVideoBackend: "local" | "cloud";
  videoSeconds: number | null;
}
export interface Deployment {
  defaults: {
    edit: Setting;
    image: Setting;
    video: Setting;
    text: Setting;
    textModels: string[];
    profiles: { id: string; label: string; kind: string; ready: boolean }[];
  };
  catalogue: Flag[];
  dream: { [K in DreamOverride]: Source & { key: string; value: DreamSettings[K] | null } } & {
    [K in DreamTiming]: Source & { key: string; value: number };
  } & {
    [K in DreamLimit as `${K}Limit`]: Source & { key: string; value: number; bound: number };
  } & Record<"hardCeiling", Source & { key: string; value: boolean }>;
  work: { [K in keyof WorkValues]: Source & { key: string; value: WorkValues[K] } };
}
/** Values an administrator saves for everyone from Settings. */
export const deploymentQuery = queryOptions({
  queryKey: ["settings-deployment"],
  queryFn: () => api<Deployment>("/api/settings/deployment"),
});
/** A locked setting's description ends saying so; others need no note. */
export const lockedNote = (setting: Source) => (setting.locked ? " Set by the deployment." : "");

type Change = { key: string; value: string | boolean | number | null };
const applied = (data: Deployment, { key, value }: Change): Deployment => {
  const setting = (entry: Setting) =>
    entry.key === key ? { ...entry, configured: String(value), source: "studio" as const } : entry;
  const entries = <T extends object>(group: T) =>
    Object.fromEntries(
      Object.entries(group).map(([name, entry]) => [
        name,
        entry.key === key ? { ...entry, value, source: "studio" } : entry,
      ]),
    ) as T;
  return {
    ...data,
    defaults: {
      ...data.defaults,
      edit: setting(data.defaults.edit),
      image: setting(data.defaults.image),
      video: setting(data.defaults.video),
      text: setting(data.defaults.text),
    },
    dream: entries(data.dream),
    work: entries(data.work),
    catalogue: data.catalogue.map((flag) =>
      flag.key === key ? { ...flag, value: Boolean(value), source: "studio" } : flag,
    ),
  };
};

/**
 * Saves one value at once: the control follows the hand, and the saved values (or, after a failure,
 * the refetched ones with the default notification) settle it.
 */
export function useDeploymentSetting() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (change: Change) => post("/api/settings/deployment", change),
    onMutate: async (change) => {
      await client.cancelQueries({ queryKey: deploymentQuery.queryKey });
      client.setQueryData(deploymentQuery.queryKey, (data) => data && applied(data, change));
    },
    onSettled: (_answer, _error, change) => {
      if (change.key === usageStatisticsSetting)
        void client.invalidateQueries({ queryKey: preferencesQuery.queryKey });
      void client.invalidateQueries({ queryKey: deploymentQuery.queryKey });
      void client.invalidateQueries({ queryKey: modelsQuery.queryKey });
      void client.invalidateQueries({ queryKey: ["animate-profile"] });
      void client.invalidateQueries({ queryKey: assistantQuery.queryKey });
      void client.invalidateQueries({ queryKey: ["dream"] });
    },
  });
}
