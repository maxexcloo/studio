import { Group, Menu, Progress, Stack, Text } from "@mantine/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { dreamLimitReached } from "../../../../shared/dream";
import { post } from "../../api";
import { icons } from "../../ui/icons";
import { type Dream, type DreamMedia, dreamQuery, dreamQuota } from "./queries";

export function DreamAllocation({ dream }: { dream: Dream }) {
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
  if (!settings.enabled || !allocations.length) return null;
  const reached = allocations.some(({ capped, hardCapped }) => capped || hardCapped);

  return (
    <>
      <Menu.Label>
        <Group gap="xs" wrap="nowrap">
          <icons.details
            size={16}
            color={reached ? "var(--mantine-color-yellow-text)" : undefined}
            aria-hidden
          />
          Daily Quota
        </Group>
      </Menu.Label>
      <Stack gap="xs" px="sm" pb="xs">
        <Text size="xs" c="dimmed">
          {dreamQuota(dream)}
        </Text>
        {allocations.map(({ kind, label, limit, used, hardCapped }) => (
          <Stack key={kind} gap={4}>
            <Text size="xs">{label}</Text>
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
          </Stack>
        ))}
      </Stack>
      {allocations
        .filter(({ capped, hardCapped }) => capped && !hardCapped)
        .map(({ kind }) => (
          <Menu.Item
            key={kind}
            closeMenuOnClick={false}
            disabled={reset.isPending}
            leftSection={<icons.reset size={16} />}
            onClick={() => reset.mutate(kind)}
          >
            {kind === "image" ? "Reset Image Limit" : "Reset Video Limit"}
          </Menu.Item>
        ))}
      <Menu.Divider />
    </>
  );
}
