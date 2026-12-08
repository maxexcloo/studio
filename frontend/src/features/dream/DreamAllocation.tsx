import { ActionIcon, Button, Group, Progress, Stack, Text } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { type DreamState, api } from "studio-web";

import { ChipPopup } from "../../ui/ChipPopup";
import { icons } from "../../ui/icons";
import type { DreamKind } from "./cards";

const labels = { image: "Images", video: "Videos" } as const;

const reasons: Record<string, string> = {
  exploring: "Dream is exploring something new.",
  learning: "Dream is making something.",
  offline: "Dream waits for its models to return.",
  quota_reached: "Today's limit is reached.",
  waiting: "Dream works when the queue is free.",
};

/** What Dream is doing, in one line. */
export const dreamStatus = (state: DreamState) =>
  !state.effective.enabled
    ? "Dream is off."
    : state.paused
      ? "Dream is paused."
      : state.error || reasons[state.status] || reasons.waiting;

/**
 * Today's share in one line, such as "12/100 images · 0/50 videos today"; after Reset Limit the
 * counts run from the reset instead.
 */
export function dreamQuota({ effective, image, video }: DreamState) {
  const shares = [
    effective.images && `${image.used}/${image.limit} images`,
    effective.videos && `${video.used}/${video.limit} videos`,
  ].filter(Boolean);
  const reset = image.used !== image.admitted || video.used !== video.admitted;
  return shares.length ? `${shares.join(" · ")} ${reset ? "since reset" : "today"}` : "";
}

/**
 * Once a kind reaches its daily limit, the toolbar offers its allocation: how much of it is used,
 * and Reset Limit, unless the administrator's ceiling is reached.
 */
export function DreamAllocation({ state }: { state: DreamState }) {
  const [opened, setOpened] = useState(false);
  const reset = useMutation({
    mutationFn: (kind: DreamKind) =>
      api.request("POST /api/plugins/dream/reset-limit", { body: { kind } }),
  });
  const allocations = (["image", "video"] as const)
    .filter((kind) => state.effective[kind === "image" ? "images" : "videos"])
    .map((kind) => {
      const quota = state[kind];
      return {
        kind,
        quota,
        hardCapped: quota.admitted >= quota.ceiling,
        capped: quota.limit > 0 && quota.used >= quota.limit,
      };
    })
    .filter(({ quota }) => quota.limit > 0);
  if (
    !state.effective.enabled ||
    !allocations.some(({ capped, hardCapped }) => capped || hardCapped)
  )
    return null;
  return (
    <ChipPopup
      title="Daily Dream Allocation"
      actions={
        <Text size="xs" c="dimmed">
          {dreamQuota(state)}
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
        {allocations.map(({ kind, quota, capped, hardCapped }) => (
          <Stack key={kind} gap={4}>
            <Text size="sm">{labels[kind]}</Text>
            <Progress
              size="xs"
              value={hardCapped ? 100 : Math.min(100, (quota.used / quota.limit) * 100)}
              aria-label={`${labels[kind]} Allocation`}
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
                  disabled={reset.isPending}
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
