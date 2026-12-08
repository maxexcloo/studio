import { Button } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StudioError, api, settingsKeys, settingsQueries } from "studio-web";

import { EmptyState } from "../../ui/EmptyState";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { upkeepLeft, upkeepSummary } from "./upkeep";

/**
 * Settings › Studio › Gallery Upkeep: what the background captions and similarity vectors have
 * left, and Catch Up, which retries what failed. `descriptions.progress` follows it.
 */
export function GalleryUpkeep() {
  const client = useQueryClient();
  const status = useQuery({
    ...settingsQueries.descriptions(),
    // Studio answers 409 when no vision or embedding model can describe the gallery.
    retry: (failures, error) =>
      !(error instanceof StudioError && error.status === 409) && failures < 3,
  });
  const run = useMutation({
    mutationFn: () => api.request("POST /api/admin/gallery/descriptions"),
    onSuccess: (answer) => client.setQueryData(settingsKeys.descriptions, answer),
  });
  const data = status.data;
  const idle = data && !upkeepLeft(data) && !data.failed;
  return (
    <SettingGroup title="Gallery Upkeep">
      {status.error instanceof StudioError && status.error.status === 409 ? (
        <EmptyState inline>Gallery descriptions need a vision or embedding model.</EmptyState>
      ) : (
        <SettingRow
          label="Descriptions"
          description={data ? upkeepSummary(data) : "Captions and vectors for search and Similar."}
        >
          <Button
            size="compact-sm"
            variant="default"
            disabled={!data || idle || run.isPending}
            onClick={() => run.mutate()}
          >
            Catch Up
          </Button>
        </SettingRow>
      )}
    </SettingGroup>
  );
}
