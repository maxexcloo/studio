import { Button, Progress, Select, Text } from "@mantine/core";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { api, post } from "../../api";
import { SettingRow } from "../../ui/SettingRows";

type PassScope = "all" | "outdated" | "missing";
type GalleryPassProps = {
  route: string;
  label: string;
  description: string;
  remaining: string;
  progressLabel: string;
  scopeLabel?: string;
  users?: { value: string; label: string; ownerId?: string }[];
};

/** Background work with a maintenance pass over existing results. */
export const galleryPasses: Record<string, Omit<GalleryPassProps, "label" | "users">> = {
  STUDIO_GALLERY_CAPTIONS: {
    route: "/api/gallery/captions",
    description: "Caption existing gallery images.",
    remaining: "to caption",
    progressLabel: "Caption Progress",
    scopeLabel: "Images to Caption",
  },
  STUDIO_GALLERY_TITLES: {
    route: "/api/gallery/titles",
    description: "Title existing results from their prompts.",
    remaining: "to title",
    progressLabel: "Title Progress",
  },
  STUDIO_NEXT_STEPS: {
    route: "/api/gallery/suggestions",
    description: "Retry missing suggestions for recent results.",
    remaining: "to prepare",
    progressLabel: "Suggestions Progress",
  },
  STUDIO_IMAGE_SEARCH: {
    route: "/api/gallery/embeddings",
    description: "Index existing gallery images for search.",
    remaining: "to index",
    progressLabel: "Index Progress",
  },
};

/** An administrator's pass over idle gallery work (backend/domain/idle-work.ts). */
interface PassStatus {
  state: "ready" | "running" | "waiting" | "stopped" | "finished" | "unavailable";
  active: boolean;
  blocked?: boolean;
  reason: string;
  done: number;
  failed: number;
  remaining: number;
  total: number;
  /** The latest pass's scope, which `remaining` counts. */
  scope: PassScope;
  /** Items each scope's pass would take now. */
  scopes: Record<PassScope, number>;
  ownerScopes?: Record<string, Record<PassScope, number>>;
  perMinute: number;
  etaSeconds: number | null;
}
const ownerQuery = (owner: string) => (owner === "all" ? "" : `?${new URLSearchParams({ owner })}`);
const passQuery = (route: string, owner: string) =>
  queryOptions({
    queryKey: ["gallery-pass", route, owner],
    queryFn: ({ signal }) => api<PassStatus>(route + ownerQuery(owner), { signal }),
    gcTime: Infinity,
    // Progress moves while a pass runs; otherwise only a new image changes it.
    refetchInterval: (query) =>
      query.state.data?.active || query.state.data?.blocked ? 2_000 : 60_000,
  });
export const galleryMaintenanceQueries = Object.values(galleryPasses).map(({ route }) =>
  passQuery(route, "all"),
);

const count = (value: number) => value.toLocaleString();
const eta = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "under a minute left";
  if (minutes < 60) return `about ${minutes} min left`;
  return `about ${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
};
const stateLabel = {
  ready: "Ready",
  running: "Running",
  waiting: "Waiting for Studio to be idle",
  stopped: "Stopped",
  finished: "Finished",
  unavailable: "Unavailable",
};
// Every pass's pickers share one width, wide enough for an account name and its count.
const pickerWidth = 200;

const scopeLabels: Record<PassScope, string> = {
  all: "All",
  missing: "Missing",
  outdated: "Out of Date",
};

/**
 * A Settings › Studio › Catch Up row that starts or stops a background feature's pass over the
 * gallery at `route` and follows it; with `scopeLabel` it also chooses the pass's scope (All,
 * Missing or Out of Date, the default). In account mode it can target a single user.
 */
export function GalleryPass({
  route,
  label,
  description,
  remaining,
  progressLabel,
  scopeLabel,
  users,
}: GalleryPassProps) {
  const client = useQueryClient();
  const [owner, setOwner] = useState("all");
  const query = passQuery(route, owner);
  const status = useQuery(query);
  const allOwnersQuery = passQuery(route, "all");
  const { data: allOwners } = useQuery({
    ...allOwnersQuery,
    enabled: owner !== "all",
    refetchInterval: 60_000,
  });
  const [chosen, setChosen] = useState<PassScope>("outdated");
  const change = useMutation({
    mutationFn: (action: "start" | "stop") =>
      post<PassStatus>(
        `${route}/${action}${ownerQuery(owner)}`,
        action === "start" ? { scope: chosen } : undefined,
      ),
    onSuccess: (data) => {
      client.setQueryData(query.queryKey, data);
      if (owner !== "all") void client.invalidateQueries({ queryKey: allOwnersQuery.queryKey });
    },
  });
  const data = status.data;
  // A running pass shows its own scope; otherwise the one to start.
  const scope = data?.active ? data.scope : chosen;
  const ownerId = users?.find(({ value }) => value === owner)?.ownerId ?? owner;
  const scopes =
    data?.scopes ??
    (owner !== "all" && allOwners?.ownerScopes
      ? (allOwners.ownerScopes[ownerId] ?? { all: 0, missing: 0, outdated: 0 })
      : undefined);
  const progress = data && data.total ? ((data.done + data.failed) / data.total) * 100 : 0;
  const summary = data
    ? [
        data.state === "unavailable" ? `Unavailable: ${data.reason}` : stateLabel[data.state],
        data.state === "ready"
          ? `${count(data.scopes[scope])} ${remaining}`
          : `${count(data.done)} of ${count(data.total)}`,
        data.failed && `${count(data.failed)} failed`,
        data.active && data.perMinute && `${data.perMinute} a minute`,
        data.active && data.etaSeconds !== null && eta(data.etaSeconds),
      ]
        .filter(Boolean)
        .join(" · ")
    : scopes && `${count(scopes[scope])} ${remaining}`;
  return (
    <SettingRow
      label={label}
      description={
        <>
          {description}
          {summary && (
            <Text span display="block" size="xs" aria-live="polite">
              {summary}
            </Text>
          )}
        </>
      }
    >
      {data && (data.active || data.state === "stopped") && (
        <Progress size="sm" w={96} value={progress} aria-label={progressLabel} />
      )}
      {users && (
        <Select
          aria-label={`${label} Users`}
          w={pickerWidth}
          size="xs"
          data={users.map(({ value, label, ownerId }) => {
            const total =
              value === owner && data
                ? data.scopes[scope]
                : value === "all"
                  ? allOwners?.scopes[scope]
                  : allOwners?.ownerScopes &&
                    (allOwners.ownerScopes[ownerId ?? value]?.[scope] ?? 0);
            return { value, label: total === undefined ? label : `${label} (${count(total)})` };
          })}
          value={owner}
          allowDeselect={false}
          searchable={users.length > 8}
          disabled={data?.active || change.isPending}
          onChange={(value) => value && setOwner(value)}
        />
      )}
      {scopeLabel && (
        <Select
          aria-label={scopeLabel}
          w={pickerWidth}
          size="xs"
          data={(["all", "missing", "outdated"] as const).map((value) => ({
            value,
            label: scopes ? `${scopeLabels[value]} (${count(scopes[value])})` : scopeLabels[value],
          }))}
          value={scope}
          allowDeselect={false}
          disabled={data?.active}
          onChange={(value) => value && setChosen(value as PassScope)}
        />
      )}
      {data?.active ? (
        <Button
          size="compact-sm"
          variant="default"
          aria-label={`Stop ${label}`}
          disabled={change.isPending}
          onClick={() => change.mutate("stop")}
        >
          Stop
        </Button>
      ) : (
        <Button
          size="compact-sm"
          variant="default"
          aria-label={`Catch Up ${label}`}
          disabled={
            !data || data.state === "unavailable" || !data.scopes[scope] || change.isPending
          }
          onClick={() => change.mutate("start")}
        >
          Catch Up
        </Button>
      )}
    </SettingRow>
  );
}
