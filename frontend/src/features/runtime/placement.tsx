import { Stack, Text } from "@mantine/core";
import { queryOptions } from "@tanstack/react-query";

import type { RuntimeOperation, RuntimePreview, RuntimeStatus } from "../../../../shared/runtime";
import { api, post } from "../../api";

export const runtimeStatusQuery = queryOptions({
  queryKey: ["runtime-status"],
  queryFn: () => api<RuntimeStatus>("/api/runtime"),
  // Follow a running change closely; otherwise refresh with the service status.
  refetchInterval: (query) => (query.state.data?.operation ? 2000 : 15000),
});

/** Applies a previewed placement; the signature proves nothing changed since the preview. */
/** What starting `start` beside the running workloads, or placing exactly `workloads`, would change. */
export const previewPlacement = (body: { start: string[] } | { workloads: string[] }) =>
  post<RuntimePreview>("/api/runtime/preview", body);

export const applyPlacement = (plan: RuntimePreview) =>
  post<RuntimeOperation>("/api/runtime/apply", {
    workloads: plan.target,
    signature: plan.signature,
  });

/** What a previewed placement stops, starts and keeps, for its confirmation. */
export function PlacementChanges({
  preview,
  label,
}: {
  preview: RuntimePreview;
  label: (id: string) => string;
}) {
  const names = (ids: string[]) => (ids.length ? ids.map(label).join(", ") : "None");
  return (
    <Stack gap={4}>
      <Text size="sm">Stop: {names(preview.stop)}</Text>
      <Text size="sm">Start: {names(preview.start)}</Text>
      <Text size="sm">Keep: {names(preview.keep)}</Text>
      <Text size="xs" c="dimmed">
        Accepted work on the stopping workloads finishes and saves first.
      </Text>
    </Stack>
  );
}
