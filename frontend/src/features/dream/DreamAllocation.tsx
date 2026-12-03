import { ActionIcon, Button, Group, Progress, Stack, Text } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { dreamLimitReached } from "../../../../shared/dream";
import { post } from "../../api";
import { ChipPopup } from "../../ui/ChipPopup";
import { icons } from "../../ui/icons";
import { type Dream, type DreamMedia, dreamQuery, dreamQuota } from "./queries";

export function DreamAllocation({ dream }: { dream: Dream }) {
  const [opened, setOpened] = useState(false);
  const client = useQueryClient();
  const reset = useMutation({
    mutationFn: (kind: DreamMedia) => post<Dream>("/api/dream/reset-limit", { kind }),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey: dreamQuery.queryKey, exact: true });
      client.setQueryData(dreamQuery.queryKey, data);
    },
    onError: () => void client.invalidateQueries({ queryKey: dreamQuery.queryKey, exact: true }),
  });
  const { settings, limits, today, usage = today, admitted } = dream;
  const allocations = (
    [
      {
        kind: "image",
        label: "Images",
        enabled: settings.images,
        limit: settings.dailyImages,
        used: usage.images,
        admitted: admitted?.images,
        ceiling: limits.dailyImages,
      },
      {
        kind: "video",
        label: "Videos",
        enabled: settings.videos,
        limit: settings.dailyVideos,
        used: usage.videos,
        admitted: admitted?.videos,
        ceiling: limits.dailyVideos,
      },
    ] as const
  )
    .filter(({ enabled, limit }) => enabled && limit > 0)
    .map((allocation) => {
      const { admitted, ceiling, kind } = allocation;
      return {
        ...allocation,
        hardCapped: admitted !== undefined && admitted >= ceiling,
        capped: dreamLimitReached(settings, usage, kind),
      };
    });
  if (!settings.enabled || !allocations.some(({ capped, hardCapped }) => capped || hardCapped))
    return null;

  return (
    <ChipPopup
      title="Daily Dream Allocation"
      actions={
        <Text size="xs" c="dimmed">
          {dreamQuota(dream)}
        </Text>
      }
      floating
      tooltip="Daily Dream Limit Reached"
      position="bottom-end"
      opened={opened}
      onOpenedChange={setOpened}
      target={
        <ActionIcon
          variant="subtle"
          color="yellow"
          aria-label="Dream Allocation"
          onClick={() => setOpened(!opened)}
        >
          <icons.details size={18} />
        </ActionIcon>
      }
    >
      <Stack gap="sm">
        {allocations.map(({ kind, label, limit, used, capped, hardCapped }) => (
          <Stack key={kind} gap={4}>
            <Text size="sm">{label}</Text>
            <Progress
              size="xs"
              value={hardCapped ? 100 : Math.min(100, (used / limit) * 100)}
              aria-label={`${label} Allocation`}
            />
            {hardCapped && (
              <Text size="xs" c="dimmed">
                Administrator's daily ceiling reached.
              </Text>
            )}
            {capped && !hardCapped && (
              <Group justify="flex-end">
                <Button
                  size="compact-sm"
                  variant="default"
                  aria-label={kind === "image" ? "Reset Image Limit" : "Reset Video Limit"}
                  loading={reset.isPending && reset.variables === kind}
                  disabled={reset.isPending && reset.variables !== kind}
                  onClick={() => reset.mutate(kind)}
                >
                  Reset Limit
                </Button>
              </Group>
            )}
          </Stack>
        ))}
      </Stack>
    </ChipPopup>
  );
}
