import { Button } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, settingsKeys, settingsQueries } from "studio-web";
import type { LegacySyncResult } from "studio-web/types";

import { formatDateTime } from "../../ui/dates";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";

/** "Synced 5 Dec 2026, 14:02 · 1,204 items", or what went wrong. */
function lastSync(last?: LegacySyncResult) {
  if (!last) return "Studio hasn't synced yet.";
  const when = formatDateTime(last.finishedAt);
  if (last.error) return `Failed ${when}: ${last.error}`;
  return `Synced ${when} · ${last.stats.media.toLocaleString()} items, ${last.stats.accounts.toLocaleString()} accounts`;
}

/**
 * Settings › Studio › Legacy Sync, while a live legacy Studio is mounted until cutover: the last
 * sync and Sync Now. Without a `legacy` block Studio has no such route, so the group stays away.
 */
export function LegacySync() {
  const client = useQueryClient();
  const status = useQuery(settingsQueries.legacySync());
  const sync = useMutation({
    mutationFn: () => api.request("POST /api/admin/legacy-sync"),
    onSuccess: (answer) => client.setQueryData(settingsKeys.legacySync, answer),
  });
  const data = status.data;
  if (!data) return null;
  return (
    <SettingGroup title="Legacy Sync">
      <SettingRow
        label="Last Sync"
        description={data.running ? "Syncing now." : lastSync(data.last)}
      >
        <Button
          size="compact-sm"
          variant="default"
          disabled={data.running || sync.isPending}
          onClick={() => sync.mutate()}
        >
          Sync Now
        </Button>
      </SettingRow>
    </SettingGroup>
  );
}
