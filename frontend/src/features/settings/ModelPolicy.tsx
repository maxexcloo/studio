import { Switch } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { api, keys, queries } from "studio-web";
import type { StoreAdminState } from "studio-web/types";

import { compareNames } from "../../ui/compareNames";
import { EmptyState } from "../../ui/EmptyState";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useProfiles } from "../generation/composer/models";
import { useSave } from "./useSave";

/**
 * Settings › Groups › Uncensored Models: the local models only groups with Uncensored may use.
 * Each switch saves at once; `model.policy.changed` refreshes every account's models.
 */
export function ModelPolicy() {
  const restricted = useQuery(queries.admin()).data?.restrictedModels ?? [];
  const local = useProfiles().profiles.filter((profile) => !profile.cloud);
  const mark = useSave<StoreAdminState, { model: string; uncensored: boolean }>({
    queryKey: keys.admin,
    run: async (body) => {
      await api.request("PUT /api/admin/model-policy", { body });
    },
    apply: (data, { model, uncensored }) => ({
      ...data,
      restrictedModels: uncensored
        ? [...(data.restrictedModels ?? []), model]
        : (data.restrictedModels ?? []).filter((each) => each !== model),
    }),
  });
  return (
    <SettingGroup title="Uncensored Models">
      {local.length === 0 && <EmptyState inline>No local models.</EmptyState>}
      {[...local]
        .sort((a, b) => compareNames(a.name, b.name))
        .map((profile) => (
          <SettingRow key={profile.id} label={profile.name} description={profile.id}>
            <Switch
              aria-label={`${profile.name} Is Uncensored`}
              checked={restricted.includes(profile.id)}
              onChange={(event) =>
                mark.mutate({ model: profile.id, uncensored: event.currentTarget.checked })
              }
            />
          </SettingRow>
        ))}
    </SettingGroup>
  );
}
