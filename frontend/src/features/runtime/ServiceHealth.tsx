import { Group, Stack, Text } from "@mantine/core";
import { type UseQueryResult, queryOptions, useQuery } from "@tanstack/react-query";
import { Circle } from "lucide-react";
import { queries } from "studio-web";
import type { HttpapiServiceDiagnostic } from "studio-web/types";

import { plural } from "../../../shared/plural";
import type { ServiceHealth, ServicesStatus } from "../../../shared/services";
import { api } from "../../api";
import { EmptyState } from "../../ui/EmptyState";

// Settings › Workers and the composer still read legacy's worker listing through these.
export const healthColour = (state: ServiceHealth) =>
  ({ healthy: "green", offline: "red", parked: "gray", unknown: "yellow", waiting: "yellow" })[
    state
  ];
/** A worker's failing or stopped state, else Busy or Idle, then how much waits for it. */
export const activity = (state: ServiceHealth, running: boolean, queued: number) =>
  [
    state !== "healthy"
      ? { offline: "Offline", parked: "Stopped", unknown: "Unknown", waiting: "Waiting" }[state]
      : running
        ? "Busy"
        : "Idle",
    queued > 0 && `${queued} Queued`,
  ].filter((part) => part !== false);
export const servicesStatusQuery = queryOptions({
  queryKey: ["services-status"],
  queryFn: () => api<ServicesStatus>("/api/services/status"),
});

type Service = HttpapiServiceDiagnostic;
const kinds = ["images", "videos", "text"];
const names: Record<string, string> = {
  cloud: "Cloud",
  images: "Images",
  text: "Text",
  videos: "Videos",
};
/** A kind with no models is stopped on purpose, not failing. */
const stateColour: Record<string, string> = {
  failed: "red",
  offline: "red",
  ready: "green",
  unavailable: "gray",
};
const stateLabel: Record<string, string> = {
  failed: "Failed",
  offline: "Offline",
  unavailable: "Stopped",
};

/**
 * Header summary: partial readiness is yellow, nothing usable is red and nothing is green until it
 * is observed. Kinds without models were stopped on purpose, so they never count as failing.
 */
export function serviceSummary({ data, error }: UseQueryResult<Service[] | null>) {
  const all = (data ?? []).filter((service) => kinds.includes(service.id)).map((s) => s.state);
  const states = all.filter((state) => state !== "unavailable");
  if (error) return { colour: "yellow", label: "Service Status Unavailable" };
  if (!all.length) return { colour: "gray", label: "Checking Services" };
  if (!states.length) return { colour: "gray", label: "Services Stopped" };
  if (states.every((state) => state === "ready"))
    return {
      colour: "green",
      label: states.length < all.length ? "Services Running · Some Stopped" : "Services Running",
    };
  if (states.every((state) => state === "offline" || state === "failed"))
    return { colour: "red", label: "Services Unavailable" };
  return { colour: "yellow", label: "Services Partly Available" };
}

/** A kind's models and what the account's work on them is doing. */
const serviceDetail = (service: Service) =>
  [
    plural(service.models, "Model"),
    stateLabel[service.state] ?? (service.running ? "Busy" : "Idle"),
    service.queued > 0 && `${service.queued} Queued`,
  ]
    .filter(Boolean)
    .join(" · ");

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
  reason?: string;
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

/** The cloud plugin's daily use, once it is configured for the account. */
function cloudLine(cloud: Service) {
  const usage = cloud.usage;
  const share = usage?.limit ? Math.round((100 * usage.used) / usage.limit) : undefined;
  return (
    <SummaryLine
      key="cloud"
      label="Cloud"
      detail={share === undefined ? "Unknown" : `${share}% Used`}
      colour={share === undefined ? "yellow" : share >= 100 ? "red" : "green"}
      reason={usage?.resetsAt && `Resets ${new Date(usage.resetsAt).toLocaleString()}.`}
    />
  );
}

/**
 * The status panel's quiet summary, one line per kind: its health dot, its models and their
 * state. Text without a model runs in the cloud. Cloud sits between Videos and Text. Read-only and
 * the same for everyone; Settings › Workers holds the controls.
 */
export function ServiceHealthSummary() {
  const status = useQuery(queries.services());
  if (status.error)
    return (
      <Text size="sm" c="red">
        {status.error.message}
      </Text>
    );
  const services = status.data ?? [];
  const cloud = services.find((service) => service.id === "cloud" && service.state !== "disabled");
  const line = (service: Service) => {
    const cloudOnly = service.id === "text" && !service.models && !!cloud;
    return (
      <SummaryLine
        key={service.id}
        label={names[service.id] ?? service.id}
        detail={cloudOnly ? "Cloud only" : serviceDetail(service)}
        colour={cloudOnly ? "gray" : (stateColour[service.state] ?? "yellow")}
        hollow={cloudOnly}
      />
    );
  };
  const shown = services.filter((service) => kinds.includes(service.id));
  return (
    <Stack gap={4} component="section" aria-label="Service Status">
      {status.isPending && (
        <Text size="sm" c="dimmed">
          Checking Services
        </Text>
      )}
      {shown.filter((service) => service.id !== "text").map(line)}
      {cloud && cloudLine(cloud)}
      {shown.filter((service) => service.id === "text").map(line)}
      {status.data && !shown.length && <EmptyState fill>No services.</EmptyState>}
    </Stack>
  );
}
