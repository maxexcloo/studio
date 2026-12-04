import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";

import type { Deployment, DeploymentSource, Setting } from "../../../../shared/deployment";
import { usageStatisticsSetting } from "../../../../shared/usage-statistics";
import { api, post } from "../../api";
import { modelsQuery } from "../generation/GenerationProvider";
import { assistantQuery } from "../generation/PromptAssistant";
import { preferencesQuery } from "./accountPreferences";

/** Values an administrator saves for everyone from Settings. */
export const deploymentQuery = queryOptions({
  queryKey: ["settings-deployment"],
  queryFn: () => api<Deployment>("/api/settings/deployment"),
});
/** A locked setting's description ends saying so; others need no note. */
export const lockedNote = (setting: DeploymentSource) =>
  setting.locked ? " Set by the deployment." : "";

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
