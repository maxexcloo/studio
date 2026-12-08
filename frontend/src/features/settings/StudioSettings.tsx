import { Stack, Switch, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { api, queries, settingsKeys, settingsQueries } from "studio-web";
import type { StudioResponse } from "studio-web/types";

import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { DeleteFailedItems } from "./DeleteFailedItems";
import { GalleryUpkeep } from "./GalleryUpkeep";
import { useSave } from "./useSave";

const signInNames: Record<string, string> = {
  local: "Studio Accounts",
  oidc: "Single Sign-On",
  "single-user": "Single User",
};

type UsageEvents = StudioResponse<"GET /api/admin/usage-events">;

/**
 * Settings › Studio: how this Studio is deployed, the gallery's upkeep, usage collection and
 * failed items. Configuration holds the rest.
 */
export function StudioSettings() {
  const deployment = useQuery(queries.deployment()).data;
  const usage = useQuery(settingsQueries.usageEvents()).data;
  const collect = useSave<UsageEvents, boolean>({
    queryKey: settingsKeys.usageEvents,
    run: (enabled) => api.request("PUT /api/admin/usage-events", { body: { enabled } }),
    apply: (data, enabled) => ({ ...data, enabled }),
  });
  return (
    <Stack gap="lg">
      {/* Groups run A–Z, the Danger Zone last. */}
      <SettingGroup title="Deployment">
        <SettingRow label="Address" description="Where people and MCP clients reach Studio." wide>
          <Text size="sm" style={{ wordBreak: "break-all" }}>
            {deployment?.publicUrl}
          </Text>
        </SettingRow>
        <SettingRow
          label="Plugins"
          description="Running now; Configuration turns them on and off."
          wide
        >
          <Text size="sm">{deployment?.plugins?.join(", ") || "None"}</Text>
        </SettingRow>
        <SettingRow label="Sign-In">
          <Text size="sm">{deployment && signInNames[deployment.signIn]}</Text>
        </SettingRow>
      </SettingGroup>
      <GalleryUpkeep />
      <SettingGroup title="Usage Statistics">
        <SettingRow
          label="Collect Usage Statistics"
          description="Count interface actions, such as opening suggestions, without recording who acted."
        >
          <Switch
            aria-label="Collect Usage Statistics"
            checked={!!usage?.enabled}
            disabled={!usage}
            onChange={(event) => collect.mutate(event.currentTarget.checked)}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup danger>
        <DeleteFailedItems />
      </SettingGroup>
    </Stack>
  );
}
