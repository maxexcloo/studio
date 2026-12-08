import { Button, Group, Stack, Switch, Text } from "@mantine/core";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api, keys, queries, settingsKeys, settingsQueries } from "studio-web";
import { cloudKeys } from "studio-web/cloud";
import type { StoreQueueState } from "studio-web/types";

import { icons } from "../../ui/icons";
import { plural } from "../../ui/plural";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { usePlugin } from "../auth/AccountGate";
import { ServiceHealthSummary } from "../runtime/ServiceHealth";
import { CloudCredits } from "./CloudCredits";
import { DeleteFailedItems } from "./DeleteFailedItems";
import { GalleryUpkeep } from "./GalleryUpkeep";
import { UnfinishedItems } from "./UnfinishedItems";
import { useSave } from "./useSave";
import { WorkerModels } from "./WorkerModels";

const workerKeys = [
  keys.models,
  keys.queue,
  keys.services,
  settingsKeys.jobs,
  settingsKeys.maintenance,
  cloudKeys.credits,
];

/**
 * Settings › Workers: what Radiance serves and how, the shared queue, cloud credits, the gallery's
 * background upkeep and failed items. Job and
 * model events keep them current; Refresh reads them again, such as after Radiance loads a model.
 */
export function WorkerSettings({ heading }: { heading: ReactNode }) {
  const client = useQueryClient();
  const cloud = usePlugin("cloud");
  const queue = useQuery(queries.queue()).data;
  const unfinished = useQuery(settingsQueries.maintenance()).data?.unfinished;
  const [managing, setManaging] = useState(false);
  const refreshing =
    useIsFetching({
      predicate: (query) =>
        workerKeys.some((key) => key.every((part, i) => query.queryKey[i] === part)),
    }) > 0;
  const hold = useSave<StoreQueueState, boolean>({
    queryKey: keys.queue,
    run: (paused) => api.request("PUT /api/admin/queue", { body: { paused } }),
    apply: (state, held) => ({ ...state, held }),
  });
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Workers"
          actions={
            <ToolbarAction
              label="Refresh"
              icon={icons.refresh}
              variant="default"
              disabled={refreshing}
              onClick={() =>
                workerKeys.forEach((queryKey) => void client.refetchQueries({ queryKey }))
              }
            />
          }
        />
      </SectionHeader>
      {/* Groups run A–Z. */}
      {cloud && <CloudCredits />}
      <GalleryUpkeep />
      <WorkerModels />
      <SettingGroup title="Queue">
        <SettingRow
          label="Hold Queue"
          description="Hold new work for every account; running work finishes and accepted work waits."
        >
          <Switch
            aria-label="Hold Queue"
            checked={!!queue?.held}
            disabled={!queue}
            onChange={(event) => hold.mutate(event.currentTarget.checked)}
          />
        </SettingRow>
        <SettingRow
          label="Unfinished Items"
          description="Work waiting or running for every account. Each account stops, retries or clears its own in the queue; Manage does it for any account."
        >
          <Group gap="xs" wrap="nowrap">
            {unfinished !== undefined && <Text size="sm">{plural(unfinished, "item")}</Text>}
            <Button size="compact-sm" variant="default" onClick={() => setManaging(true)}>
              Manage
            </Button>
          </Group>
          <UnfinishedItems opened={managing} onClose={() => setManaging(false)} />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Services">
        <ServiceHealthSummary />
      </SettingGroup>
      <SettingGroup danger>
        <DeleteFailedItems />
      </SettingGroup>
    </Stack>
  );
}
