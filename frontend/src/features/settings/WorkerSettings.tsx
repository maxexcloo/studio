import { Stack } from "@mantine/core";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { icons } from "../../ui/icons";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { textCreditsQuery } from "../runtime/CloudCredits";
import { runtimeStatusQuery } from "../runtime/placement";
import { RuntimePanel } from "../runtime/RuntimePanel";
import { runtimeQueueQuery } from "../runtime/RuntimeWorkloads";
import { servicesStatusQuery } from "../runtime/ServiceHealth";

const workerQueries = [
  servicesStatusQuery.queryKey,
  runtimeStatusQuery.queryKey,
  runtimeQueueQuery.queryKey,
  textCreditsQuery.queryKey,
];
export function WorkerSettings({
  heading,
  onOpenUnfinished,
}: {
  heading: ReactNode;
  onOpenUnfinished: () => void;
}) {
  const client = useQueryClient();
  const refreshing =
    useIsFetching({
      predicate: (query) => workerQueries.some((key) => key[0] === query.queryKey[0]),
    }) > 0;
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Workers"
          actions={
            <>
              <ToolbarAction
                label="Unfinished Items"
                icon={icons.unfinished}
                variant="default"
                onClick={onOpenUnfinished}
              />
              <ToolbarAction
                label="Refresh"
                icon={icons.refresh}
                variant="default"
                disabled={refreshing}
                onClick={() =>
                  workerQueries.forEach((queryKey) => void client.refetchQueries({ queryKey }))
                }
              />
            </>
          }
        />
      </SectionHeader>
      <RuntimePanel />
    </Stack>
  );
}
