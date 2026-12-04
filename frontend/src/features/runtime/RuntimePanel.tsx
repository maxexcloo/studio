import { Alert, Group, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { CircleDot } from "lucide-react";

import type { WorkerStatus } from "../../../../shared/services";
import { LoadingState } from "../../ui/LoadingState";
import { BenchmarkResults } from "./Benchmarks";
import { CloudCredits } from "./CloudCredits";
import { RuntimeHistory } from "./RuntimeHistory";
import { RuntimeWorkloads } from "./RuntimeWorkloads";
import { activity, healthColour, servicesStatusQuery } from "./ServiceHealth";

const capabilityLabels: Record<string, string> = {
  image: "Images",
  models: "Model Library",
  upscale: "Upscale",
  video: "Videos",
};

/** "11.2 GiB Free" from a worker's free memory in bytes. */
const gibFree = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB Free`;

/** What a media worker runs, its state unless stopped on purpose, what waits and its free memory. */
const workerDetail = (worker: WorkerStatus) =>
  [
    worker.capabilities.map((id) => capabilityLabels[id] || id).join(", "),
    ...(worker.state === "parked"
      ? []
      : activity(worker.state, Boolean(worker.currentJob), worker.queued)),
    worker.memoryFree !== undefined && gibFree(worker.memoryFree),
  ]
    .filter((part) => part !== false)
    .join(" · ");

/**
 * Each media worker on one compact line: its health dot and name, then what it runs, its state,
 * how much waits for it and its free memory. Its reason is the line's tooltip.
 */
function WorkerList({ workers }: { workers: WorkerStatus[] }) {
  return workers.length ? (
    <Stack gap={0} component="ul" aria-label="Workers" m={0} p={0} style={{ listStyle: "none" }}>
      {workers.map((worker) => (
        <Group
          key={worker.id}
          component="li"
          gap="xs"
          py={6}
          wrap="nowrap"
          align="baseline"
          title={worker.reason}
        >
          <CircleDot
            size={12}
            color={`var(--mantine-color-${healthColour(worker.state)}-6)`}
            style={{ flexShrink: 0, alignSelf: "center" }}
          />
          <Text size="sm">
            <Text span fw={500}>
              {worker.label}
            </Text>
            <Text span c="dimmed">
              {` · ${workerDetail(worker)}`}
            </Text>
          </Text>
        </Group>
      ))}
    </Stack>
  ) : (
    <Text size="sm" c="dimmed">
      The deployment lists no workers, so Studio can't generate.
    </Text>
  );
}
/**
 * Settings › Workers: each worker's status first, then the GPU workloads Studio controls, then the
 * rarely changed parts: benchmarks and the change history.
 */
export function RuntimePanel() {
  const status = useQuery(servicesStatusQuery);
  if (status.isPending) return <LoadingState label="Loading Workers" />;
  if (status.error) return <Alert color="red">{status.error.message}</Alert>;
  const { runtime, services: observed, workers } = status.data;
  // With runtime control, each worker's detail sits under its workload's name; only workers no
  // workload serves keep their own list.
  const details = Object.fromEntries(
    runtime.configured
      ? (workers ?? []).flatMap((worker) =>
          (worker.workloads ?? []).map((id) => [id, workerDetail(worker)]),
        )
      : [],
  );
  const listed = workers?.filter((worker) => !runtime.configured || !worker.workloads?.length);
  const workerStatus = listed && (listed.length > 0 || !workers?.length) && (
    <WorkerList workers={listed} />
  );
  // An unhealthy endpoint's reason, shown on the workloads that serve it.
  const reasons = Object.fromEntries(
    Object.values(observed)
      .flatMap((service) => service.endpoints)
      .filter((endpoint) => endpoint.state !== "healthy" && endpoint.state !== "parked")
      .flatMap((endpoint) => (endpoint.workloads ?? []).map((id) => [id, endpoint.reason])),
  );
  return (
    <Stack gap="md" aria-label="Runtime">
      {runtime.configured ? (
        <RuntimeWorkloads reasons={reasons} details={details} workerStatus={workerStatus} />
      ) : (
        <>
          {workerStatus}
          <Text size="sm" c="dimmed">
            {runtime.reason}
          </Text>
        </>
      )}
      {runtime.configured && <BenchmarkResults />}
      <CloudCredits usage={status.data.cloud} />
      {runtime.configured && <RuntimeHistory />}
    </Stack>
  );
}
