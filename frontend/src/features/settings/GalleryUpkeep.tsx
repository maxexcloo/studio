import { Button, Select, Text } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StudioError, api, settingsKeys, settingsQueries } from "studio-web";
import type { StoreDescriptionCounts } from "studio-web/types";

import { EmptyState } from "../../ui/EmptyState";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";

type Scope = "all" | "missing" | "outdated";
const scopes: { value: Scope; label: string }[] = [
  { value: "all", label: "All" },
  { value: "missing", label: "Missing" },
  { value: "outdated", label: "Out of Date" },
];
const count = (value: number) => value.toLocaleString();

/** "1,204 of 1,250 · 12 out of date", or why there are none. */
function summary(on: boolean, counts: StoreDescriptionCounts, model: string) {
  if (!on) return `Off: Studio has no ${model} model configured.`;
  return [
    `${count(counts.all - counts.missing)} of ${count(counts.all)}`,
    counts.outdated > 0 && `${count(counts.outdated)} out of date`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Settings › Studio › Gallery Upkeep: how many items have captions and similarity vectors, and a
 * pass that describes the missing, outdated or every item. `descriptions.progress` follows it.
 */
export function GalleryUpkeep() {
  const client = useQueryClient();
  const status = useQuery({
    ...settingsQueries.descriptions(),
    // Studio answers 409 when no vision or embedding model can describe the gallery.
    retry: (failures, error) =>
      !(error instanceof StudioError && error.status === 409) && failures < 3,
  });
  const [scope, setScope] = useState<Scope>("missing");
  const run = useMutation({
    mutationFn: () => api.request("POST /api/admin/gallery/descriptions", { body: { scope } }),
    onSuccess: (answer) => client.setQueryData(settingsKeys.descriptions, answer),
  });
  const data = status.data;
  const left = data && Math.max(data.captions[scope], data.vectors[scope]);
  return (
    <SettingGroup title="Gallery Upkeep">
      {status.error instanceof StudioError && status.error.status === 409 ? (
        <EmptyState inline>Gallery descriptions need a vision or embedding model.</EmptyState>
      ) : (
        <>
          <SettingRow
            label="Captions"
            description={data ? summary(data.captionsOn, data.captions, "vision") : undefined}
          />
          <SettingRow
            label="Similarity Vectors"
            description={data ? summary(data.vectorsOn, data.vectors, "embedding") : undefined}
          />
          <SettingRow
            wide
            label="Describe Gallery"
            description={
              <>
                Caption and index the chosen items again, for search and Similar.
                {data && data.failed > 0 && (
                  <Text span display="block" size="xs">
                    {count(data.failed)} couldn't be described.
                  </Text>
                )}
              </>
            }
          >
            <Select
              aria-label="Items to Describe"
              allowDeselect={false}
              data={scopes.map(({ value, label }) => ({
                value,
                label: data
                  ? `${label} (${count(Math.max(data.captions[value], data.vectors[value]))})`
                  : label,
              }))}
              value={scope}
              onChange={(value) => value && setScope(value as Scope)}
            />
            <Button
              size="compact-sm"
              variant="default"
              disabled={!left || run.isPending}
              onClick={() => run.mutate()}
            >
              Catch Up
            </Button>
          </SettingRow>
        </>
      )}
    </SettingGroup>
  );
}
