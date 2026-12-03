import { Group, Stack, Text } from "@mantine/core";
import { type UseQueryResult, queryOptions, useQuery } from "@tanstack/react-query";
import { Circle } from "lucide-react";

import { plural } from "../../../../shared/plural";
import type {
  ServiceHealth,
  ServiceKind,
  ServiceStatus,
  ServicesStatus,
} from "../../../../shared/services";
import { api } from "../../api";
import { EmptyState } from "../../ui/EmptyState";

const services = [
  { kind: "image", label: "Images" },
  { kind: "video", label: "Videos" },
  { kind: "text", label: "Text" },
] as const;
export const healthColour = (state: ServiceHealth) =>
  ({ healthy: "green", offline: "red", parked: "gray", unknown: "yellow", waiting: "yellow" })[
    state
  ];
const healthLabel = (state: ServiceHealth) =>
  ({
    healthy: "Running",
    offline: "Offline",
    parked: "Stopped",
    unknown: "Unknown",
    waiting: "Waiting",
  })[state];
/**
 * What a worker, or the workers serving a kind, are doing: its failing or stopped state, else Busy
 * or Idle, then how much waits for it. Settings › Workers and Status both read it this way.
 */
export const activity = (state: ServiceHealth, running: boolean, queued: number) =>
  [
    state !== "healthy" ? healthLabel(state) : running ? "Busy" : "Idle",
    queued > 0 && `${queued} Queued`,
  ].filter((part) => part !== false);

export const servicesStatusQuery = queryOptions({
  queryKey: ["services-status"],
  queryFn: () => api<ServicesStatus>("/api/services/status"),
  refetchInterval: 15000,
});
/**
 * Header summary: partial readiness is yellow, nothing usable is red and nothing is green until it
 * is observed. Parked services were stopped on purpose, so they never count as failing.
 */
export function serviceSummary({ data, error }: UseQueryResult<ServicesStatus>) {
  const all = Object.values(data?.services || {}).map((service) => service.state);
  const states = all.filter((state) => state !== "parked");
  if (error) return { colour: "yellow", label: "Service Status Unavailable" };
  if (!all.length) return { colour: "gray", label: "Checking Services" };
  if (!states.length) return { colour: "gray", label: "Services Stopped" };
  if (states.every((state) => state === "healthy"))
    return {
      colour: "green",
      label: states.length < all.length ? "Services Running · Some Stopped" : "Services Running",
    };
  if (states.every((state) => state === "offline" || state === "unknown"))
    return { colour: "red", label: "Services Unavailable" };
  return { colour: "yellow", label: "Services Partly Available" };
}
/**
 * A kind's workers that can run (a parked one is Stopped, not available) and what they are doing,
 * or Stopped when every one is parked.
 */
const serviceDetail = (kind: ServiceKind, service: ServiceStatus) => {
  if (service.state === "parked") return healthLabel(service.state);
  const live = service.endpoints.filter((endpoint) => endpoint.state !== "parked");
  const state =
    kind === "text"
      ? [healthLabel(service.state)]
      : activity(
          service.state,
          live.some((endpoint) => endpoint.running),
          live.reduce((sum, endpoint) => sum + (endpoint.queued ?? 0), 0),
        );
  return [plural(live.length, "worker"), ...state].join(" · ");
};
function SummaryLine({
  label,
  detail,
  colour,
  hollow = false,
  reason,
}: {
  label: string;
  detail: string;
  colour: string;
  hollow?: boolean;
  reason: string;
}) {
  return (
    <Group gap="xs" wrap="nowrap" aria-label={`${label}: ${detail}`}>
      <Circle
        size={10}
        strokeWidth={2.5}
        fill={hollow ? "none" : "currentColor"}
        style={{ flexShrink: 0, color: `var(--mantine-color-${colour}-6)` }}
      />
      <Text size="sm" miw={56}>
        {label}
      </Text>
      <Text size="sm" c="dimmed" title={reason} ml="auto" ta="right">
        {detail}
      </Text>
    </Group>
  );
}
/**
 * The status panel's quiet summary, one line per kind: its health dot, then how many workers
 * can serve it and their state. Text without a local worker runs in the cloud. Cloud, between
 * Videos and Text, gives each cloud provider account's use of its quota window. Read-only and the same for everyone;
 * Settings › Workers holds the controls.
 */
export function ServiceHealthSummary() {
  const status = useQuery(servicesStatusQuery);
  if (status.error)
    return (
      <Text size="sm" c="red">
        {status.error.message}
      </Text>
    );
  const available = services.filter(({ kind }) => status.data?.services[kind]);
  const usage = status.data?.cloud;
  const summary = ({ kind, label }: (typeof services)[number]) => {
    const service = status.data!.services[kind]!;
    const cloudOnly = kind === "text" && !service.endpoints.length;
    return (
      <SummaryLine
        key={kind}
        label={label}
        detail={cloudOnly ? "Cloud only" : serviceDetail(kind, service)}
        colour={cloudOnly ? "gray" : healthColour(service.state)}
        hollow={cloudOnly}
        reason={service.reason}
      />
    );
  };
  const cloud = usage && (
    <SummaryLine
      label="Cloud"
      detail={`${usage
        .map(
          (account) =>
            `${account.label} · ${account.used === undefined ? "Unknown" : `${Math.round(account.used)}% Used`}`,
        )
        .join(", ")}${status.data?.cloudHeld ? " · Local Only" : ""}`}
      colour={
        usage.some((account) => account.used === undefined)
          ? healthColour("unknown")
          : usage.some((account) => account.used! >= 100)
            ? healthColour("offline")
            : status.data?.cloudHeld
              ? healthColour("waiting")
              : healthColour("healthy")
      }
      reason={[
        ...usage.map((account) =>
          account.resetsAt
            ? `${account.reason} Resets ${new Date(account.resetsAt).toLocaleString()}.`
            : account.reason,
        ),
        ...(status.data?.cloudHeld
          ? ["Near the limit, Dream and chats run new work on local models."]
          : []),
      ].join(" ")}
    />
  );
  return (
    <Stack gap={4} component="section" aria-label="Service Status">
      {status.isPending && (
        <Text size="sm" c="dimmed">
          Checking Services
        </Text>
      )}
      {available.filter(({ kind }) => kind !== "text").map(summary)}
      {cloud}
      {available.filter(({ kind }) => kind === "text").map(summary)}
      {status.data && !available.length && <EmptyState fill>No services.</EmptyState>}
    </Stack>
  );
}
