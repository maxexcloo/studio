import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Collapse,
  Group,
  Menu,
  Progress,
  Stack,
  Text,
  Image as Thumbnail,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import {
  queryOptions,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ChevronDown, GripVertical, type LucideIcon } from "lucide-react";
import { type ReactNode, Suspense, useCallback, useEffect, useId, useState } from "react";
import { Link } from "react-router";

import type { ModelDownload } from "../../../../shared/library";
import type { MediaItem, ReferenceAsset } from "../../../../shared/media";
import { plural } from "../../../../shared/plural";
import { type Profile, loraName } from "../../../../shared/profiles";
import {
  type FallbackFrom,
  type QueueCancelAllResponse,
  type QueuePause,
  type QueueResponse,
  activeStatuses,
  jobsInDispatchOrder,
  pausedReason,
  pendingStatuses,
  queueCursorHeader,
  queuePromptGroup,
  queueSetGroup,
  terminalStatuses,
} from "../../../../shared/queue";
import { queueJobTitle, queueSetTitle } from "../../../../shared/queue-labels";
import { api, post, request } from "../../api";
import type { QueueJob } from "../../types";
import { formatBytes } from "../../ui/bytes";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { LoadingState } from "../../ui/LoadingState";
import { NameWithFlags } from "../../ui/NameWithFlags";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { useAccount, useIsAdmin } from "../auth/AccountGate";
import { galleryKey } from "../gallery/queries";
import { useMediaAction } from "../gallery/useMediaAction";
import { useTryAgain } from "../gallery/useTryAgain";
import { followed, viewerPath } from "../gallery/viewerLink";
import { downloadActions, useDownloadAction } from "../library/useModelDownloads";
import { useGenerationActions } from "./GenerationProvider";
import {
  JobProgressBar,
  explainedFailure,
  failedForGood,
  jobReason,
  jobStatus,
  retryable,
} from "./JobProgress";
import { loraInfoQuery } from "./LoraPicker";
import { isProfile, shownProfileName } from "./payload";
import { WritingStream } from "./PromptWriting";
import { movableJob, moveGroup } from "./queueOrder";
import { queuePollInterval } from "./queuePolling";
import { referenceLabel } from "./references";
import type { QueueRowDrag } from "./SortableQueue";

import classes from "./Queue.module.css";
type QueueListing = Omit<QueueResponse, "jobs"> & { jobs: QueueJob[]; changeCursor?: string };
async function getQueue(since?: string): Promise<QueueListing> {
  const response = await request(
    since ? `/api/queue?since=${encodeURIComponent(since)}` : "/api/queue",
  );
  const listing: QueueListing = await response.json();
  return { ...listing, changeCursor: response.headers.get(queueCursorHeader) ?? undefined };
}
export const queueQuery = queryOptions({
  queryKey: ["queue"],
  // A poll fetches only the jobs changed since the newest it holds and keeps the rest; an
  // invalidation or an unknown job fetches the whole listing.
  queryFn: async ({ client, queryKey }): Promise<QueueListing> => {
    const state = client.getQueryState<QueueListing>(queryKey);
    const held = state?.data;
    if (held?.changeCursor && !state?.isInvalidated) {
      const changes = await getQueue(held.changeCursor);
      const known = new Map([...held.jobs, ...changes.jobs].map((job) => [job.id, job]));
      const jobs = changes.ids?.map((id) => known.get(id));
      if (jobs?.every((job) => job !== undefined)) return { ...changes, jobs };
    }
    return getQueue();
  },
  // Every in-app submit (composer, viewer) invalidates this query; an idle queue still checks
  // often, so work started elsewhere (an MCP client, another tab) shows, and the gallery with it,
  // without the window regaining focus.
  refetchInterval: (query) => queuePollInterval(query.state.data?.jobs),
  select: (listing) =>
    listing.queuePositions
      ? {
          ...listing,
          jobs: listing.jobs.map((job) =>
            withQueuePosition(job, listing.queuePositions, listing.queueWorkers?.[job.id]),
          ),
        }
      : listing,
  // Polls pause while the tab is hidden, so returning checks at once, however fresh the data.
  refetchOnWindowFocus: "always",
});

export function withQueuePosition(
  job: QueueJob,
  positions: QueueResponse["queuePositions"],
  queueWorker?: string,
) {
  const queuePosition =
    positions && Object.hasOwn(positions, job.id) ? positions[job.id] : undefined;
  return job.queuePosition === queuePosition && job.queueWorker === queueWorker
    ? job
    : { ...job, queuePosition, queueWorker };
}

/** One of the account's jobs, however old: the queue lists only its latest finished ones. */
export const queueJobQuery = (id: string) =>
  queryOptions({
    queryKey: ["queue", id],
    queryFn: () => api<{ job: QueueJob }>(`/api/queue/${encodeURIComponent(id)}`),
  });
export function useQueue() {
  return useQuery(queueQuery);
}
export const queueActionKey = ["queue-action"];
/**
 * An empty `id` acts on the whole queue (`cancel-all`, `clear-failed`, `pause` and the like), or
 * with `set` on that set's work (`move` or `clear-failed`).
 */
type QueueAction = {
  id: string;
  set?: string;
  group?: string;
  action:
    | "cancel"
    | "cancel-waiting"
    | "clear"
    | "move"
    | "cancel-all"
    | "clear-failed"
    | "pause"
    | "resume"
    | "pause-all"
    | "resume-all";
  move?: { beside: string; after: boolean };
};

function queueActionPath({ id, set, group, action }: QueueAction) {
  if (group) return `/api/queue/groups/${encodeURIComponent(group)}/${action}`;
  if (set) return `/api/queue/sets/${encodeURIComponent(set)}/${action}`;
  if (id) return `/api/queue/${encodeURIComponent(id)}/${action}`;
  return `/api/queue/${action}`;
}

export function useQueueAction(jobId?: string) {
  const client = useQueryClient();
  const pending = useIsMutating({
    mutationKey: queueActionKey,
    predicate: (mutation) => {
      const pending = mutation.state.variables as QueueAction & { ids?: string[] };
      return jobId !== undefined && (pending?.id === jobId || !!pending?.ids?.includes(jobId));
    },
  });
  const action = useMutation({
    mutationKey: queueActionKey,
    mutationFn: async (value: QueueAction) => {
      const result = await post<{ job?: QueueJob } & Partial<QueueCancelAllResponse>>(
        queueActionPath(value),
        value.move,
      );
      // Stop All answers per job; one its worker couldn't confirm stopping fails like a row's Stop.
      const unconfirmed = result.outcomes?.find((outcome) => outcome.error);
      if (unconfirmed) throw new Error(unconfirmed.error);
      return result;
    },
    onMutate: async ({ id, action }) => {
      if (action !== "cancel" || !id) return;
      const detail = queueJobQuery(id).queryKey;
      await Promise.all([
        client.cancelQueries({ queryKey: queueQuery.queryKey, exact: true }),
        client.cancelQueries({ queryKey: detail, exact: true }),
      ]);
      const stopping = (job: QueueJob) =>
        job.id === id && !terminalStatuses.has(job.status) && job.status !== "saving"
          ? { ...job, cancelling: true as const, reason: "" }
          : job;
      client.setQueryData<QueueListing>(
        queueQuery.queryKey,
        (listing) => listing && { ...listing, jobs: listing.jobs.map(stopping) },
      );
      client.setQueryData<{ job: QueueJob }>(
        detail,
        (current) => current && { job: stopping(current.job) },
      );
    },
    onSettled: (_result, _error, { group, set, action }) => {
      if (group && (action === "pause" || action === "resume"))
        return client.invalidateQueries({ queryKey: queueQuery.queryKey });
      if (set && action === "clear-failed")
        return client.invalidateQueries({ queryKey: queueQuery.queryKey, exact: true });
      return Promise.all([
        client.invalidateQueries({ queryKey: queueQuery.queryKey }),
        client.invalidateQueries({ queryKey: galleryKey }),
      ]);
    },
  });
  const matching = useCallback(
    (value: QueueAction) => {
      const path = queueActionPath(value);
      return client.isMutating({
        mutationKey: queueActionKey,
        predicate: (mutation) => {
          const pending = mutation.state.variables as QueueAction;
          return pending !== undefined && queueActionPath(pending) === path;
        },
      });
    },
    [client],
  );
  const { mutate, mutateAsync } = action;
  // Stable, so consumers' callbacks keep memoised gallery tiles from rendering.
  return {
    isPending: action.isPending || pending > 0,
    mutate: useCallback(
      (value: QueueAction) => {
        if (!matching(value)) mutate(value);
      },
      [matching, mutate],
    ),
    /** Resolves to the response, or `undefined` when already in flight. */
    mutateAsync: useCallback(
      async (value: QueueAction) => (matching(value) ? undefined : mutateAsync(value)),
      [matching, mutateAsync],
    ),
  };
}
export function QueueJobAction({
  job,
  items = job.items,
  compact = false,
  onEdit,
  onRetried,
}: {
  job: QueueJob;
  /** The failed tiles an accepted retry replaces. */
  items?: MediaItem[];
  compact?: boolean;
  /** Called once a permanent failure's Edit has staged it in the composer. */
  onEdit?: () => void;
  /** Receives the replacement job once a retry is accepted. */
  onRetried?: (jobId: string) => void;
}) {
  // A retry won't change a permanent failure, so its item opens in the composer to change instead.
  if (job.status === "failed" && job.permanent && items[0])
    return <EditJob item={items[0]} compact={compact} onEdit={onEdit} />;
  return <StopOrRetry job={job} items={items} compact={compact} onRetried={onRetried} />;
}
function EditJob({
  item,
  compact,
  onEdit,
}: {
  item: MediaItem;
  compact: boolean;
  onEdit?: () => void;
}) {
  const edit = useMediaAction(item, onEdit);
  const onClick = () => edit.mutate({ operation: "image" });
  return compact ? (
    <RowButton
      label="Edit"
      name="Edit in Composer"
      icon={icons.edit}
      pending={edit.isPending}
      onClick={onClick}
    />
  ) : (
    <Button
      variant="filled"
      size="sm"
      radius="xl"
      leftSection={<icons.edit size={16} />}
      loading={edit.isPending}
      onClick={onClick}
    >
      Edit
    </Button>
  );
}
function StopOrRetry({
  job,
  items,
  compact,
  onRetried,
}: {
  job: QueueJob;
  items: MediaItem[];
  compact: boolean;
  onRetried?: (jobId: string) => void;
}) {
  const action = useQueueAction(job.id);
  const retryJobs = useTryAgain(items);
  const [retrying, setRetrying] = useState(false);
  if (terminalStatuses.has(job.status) && !failedForGood(job)) return null;
  const retry = job.status === "failed";
  const label = retry ? "Retry" : job.cancelling ? "Stopping" : "Stop";
  const pending = action.isPending || retrying;
  const onClick = async () => {
    if (!retry) return action.mutate({ id: job.id, action: "cancel" });
    setRetrying(true);
    try {
      const replacement = (await retryJobs([job.id])).get(job.id);
      if (replacement) onRetried?.(replacement);
    } finally {
      setRetrying(false);
    }
  };
  return compact ? (
    <RowButton
      label={label}
      icon={retry ? icons.retry : icons.stop}
      pending={pending}
      disabled={job.cancelling}
      onClick={() => void onClick()}
    />
  ) : (
    <Button
      variant={retry ? "filled" : "default"}
      size="sm"
      radius="xl"
      leftSection={retry ? <icons.retry size={16} /> : <icons.stop size={16} />}
      disabled={pending || job.cancelling}
      onClick={() => void onClick()}
    >
      {label}
    </Button>
  );
}
/** A queue row's or set's action as a subtle icon; `name` is a fuller accessible name. */
function RowButton({
  disabled,
  label,
  name,
  icon: Icon,
  pending,
  onClick,
}: {
  disabled?: boolean;
  label: string;
  name?: string;
  icon: LucideIcon;
  pending: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label}>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={name ?? label}
        disabled={pending || disabled}
        onClick={onClick}
      >
        <Icon size={16} />
      </ActionIcon>
    </Tooltip>
  );
}
const [SortableQueue, loadSortable] = lazyLoaded(() =>
  import("./SortableQueue").then((module) => module.default),
);
/**
 * A run's recorded settings in short: the profile, size, length, steps, seed, LoRAs and outputs.
 * `loraName` lists each LoRA by name with its strength instead of counting them.
 */
function settingChips(
  input: QueueJob["input"],
  profile?: Profile,
  loraName?: (file: string) => string,
) {
  const name = shownProfileName(
    String(input.profileName || profile?.displayName || profile?.label || ""),
  );
  const steps = input.steps && !new RegExp(`\\b${input.steps}\\s*steps?\\b`, "i").test(name);
  const loras = Array.isArray(input.loras)
    ? input.loras.filter((lora: { enabled?: boolean }) => lora.enabled !== false)
    : [];
  const seconds = Number(input.duration) || Number(input.frames) / Number(input.fps) || 0;
  return [
    name,
    input.width && input.height ? `${input.width} × ${input.height}` : "",
    input.kind === "video" && seconds ? `${Math.round(seconds * 10) / 10} s` : "",
    steps ? plural(Number(input.steps), "Step") : "",
    input.seed !== undefined && input.seed !== "" ? `Seed ${input.seed}` : "",
    ...(loraName
      ? loras.map((lora) => `${loraName(lora.name)} ${Number(lora.strength ?? 1).toFixed(2)}`)
      : [loras.length ? plural(loras.length, "LoRA") : ""]),
    Number(input.count) > 1 ? `${input.count} Outputs` : "",
  ].filter(Boolean);
}

/** What a queue item runs with, shown under its row once opened. */
function QueueJobDetails({
  job,
  profile,
  reason,
}: {
  job: QueueJob;
  profile?: Profile;
  /** Why it waits, when the row's status leaves it out. */
  reason?: string;
}) {
  const { input } = job;
  const info = useQuery(loraInfoQuery);
  const references = Array.isArray(input.referenceDetails)
    ? (input.referenceDetails as ReferenceAsset[])
    : [];
  const prompt = String(input.prompt || "").trim();
  const negative = String(input.negative || "").trim();
  return (
    <Stack gap={6} pb="xs" className={classes.details}>
      {reason && (
        <Text size="xs" c="dimmed">
          {reason}
        </Text>
      )}
      {prompt && (
        <Text size="sm" className={classes.text}>
          {prompt}
        </Text>
      )}
      {negative && (
        <Text size="xs" c="dimmed" className={classes.text}>
          Negative: {negative}
        </Text>
      )}
      <Text size="xs" c="dimmed">
        {settingChips(input, profile, (file) => loraName(file, info.data?.loras[file])).join(" · ")}
      </Text>
      {references.length > 0 && (
        <Group gap={6}>
          {references.map((asset, position) => (
            <Thumbnail
              key={`${asset.slot}:${asset.id}`}
              src={asset.thumbnailUrl || asset.url}
              alt={referenceLabel(asset, position, profile)}
              h={40}
              w={40}
              radius="sm"
            />
          ))}
        </Group>
      )}
    </Stack>
  );
}

/**
 * A row's leading slot, the same width on every row: its drag handle where it can move, else its
 * kind icon.
 */
function RowLead({
  sortable,
  drag,
  icon: Kind,
  alert,
  fixed,
}: {
  sortable: boolean;
  fixed?: boolean;
  drag?: QueueRowDrag;
  icon: LucideIcon;
  alert: boolean;
}) {
  return (
    <span className={classes.lead}>
      {sortable ? (
        <Tooltip label="Drag to Reorder">
          <ActionIcon
            ref={drag?.handleRef}
            size="sm"
            disabled={!drag}
            aria-label="Drag to Reorder"
            variant="subtle"
            color="gray"
            style={{ cursor: drag?.isDragging ? "grabbing" : "grab", touchAction: "none" }}
          >
            <GripVertical size={16} />
          </ActionIcon>
        </Tooltip>
      ) : fixed ? (
        <Tooltip
          label="Reordering is limited by worker, readiness and priority"
          events={{ hover: true, focus: true, touch: true }}
        >
          <ActionIcon
            size="sm"
            variant="subtle"
            color="gray"
            aria-label="Reordering Unavailable"
            aria-disabled
          >
            <icons.reorderFixed size={16} />
          </ActionIcon>
        </Tooltip>
      ) : (
        <Kind
          size={18}
          aria-hidden
          color={alert ? "var(--mantine-color-red-6)" : "var(--mantine-color-dimmed)"}
        />
      )}
    </span>
  );
}

const kindIcon = (job: QueueJob, failed: boolean) =>
  failed ? icons.failed : job.input?.kind === "video" ? icons.video : icons.image;

function queueProfile(job: QueueJob, profiles: Profile[]) {
  const recorded = job.items?.[0]?.settings;
  const profile = profiles.find((entry) =>
    isProfile(entry, recorded?.profileId || job.input?.profileId),
  );
  const model = shownProfileName(
    String(
      recorded?.profileName ||
        job.input?.profileName ||
        profile?.displayName ||
        profile?.label ||
        "",
    ),
  );
  return { profile, model };
}

function QueueRow({
  job,
  sortable,
  drag,
  fixed,
  onOpenItem,
}: {
  job: QueueJob;
  fixed?: boolean;
  /** Shows its drag handle, which works once `drag` arrives with the sortable list. */
  sortable: boolean;
  drag?: QueueRowDrag;
  onOpenItem?: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const detailsId = useId();
  const failed = failedForGood(job);
  // A failure opens its gallery item, where the viewer shows its details and actions.
  const item = failed ? job.items[0] : undefined;
  const Kind = kindIcon(job, failed);
  const { profile, model } = queueProfile(job, useGenerationActions().profiles);
  const paused = job.reason === pausedReason;
  const reason = jobReason(job);
  const explained = failed ? explainedFailure(job.items) : undefined;
  const status = [jobStatus(job, { model }), paused && reason].filter(Boolean).join(" · ");
  const fallback = job.input?.fallbackFrom as FallbackFrom | undefined;
  const summary = (
    <Stack gap={2}>
      <NameWithFlags
        name={
          <Text size="sm" lineClamp={2}>
            {queueJobTitle(job)}
          </Text>
        }
        flags={job.dream && <Badge color="gray">Dream</Badge>}
      />
      <Text size="xs" c={failed ? "red" : "dimmed"} lineClamp={2}>
        {status}
      </Text>
      {fallback && (
        <Text size="xs" c="dimmed" lineClamp={1} title={fallback.reason}>
          Retried on {model || "a local model"}
        </Text>
      )}
      {reason && !paused && (
        <Text size="xs" c={failed ? "red" : "dimmed"} lineClamp={2} title={reason}>
          {explained ? `${explained.title}. ${explained.hint}` : reason}
        </Text>
      )}
      <JobProgressBar job={job} />
    </Stack>
  );
  return (
    <div ref={drag?.elementRef} className={classes.row}>
      <Group wrap="nowrap" gap="sm" py="xs">
        <RowLead sortable={sortable} drag={drag} fixed={fixed} icon={Kind} alert={failed} />
        {/* Only the handle drags, so a tap here never moves the row. */}
        {item ? (
          <UnstyledButton
            className={classes.toggle}
            component={Link}
            to={viewerPath(item)}
            state={followed}
            onClick={onOpenItem}
          >
            {summary}
          </UnstyledButton>
        ) : (
          <UnstyledButton
            className={classes.toggle}
            aria-expanded={opened}
            aria-controls={detailsId}
            onClick={() => setOpened((open) => !open)}
          >
            {summary}
          </UnstyledButton>
        )}
        {job.status === "failed" && <ClearJob job={job} />}
        <QueueJobAction job={job} compact onEdit={onOpenItem} />
      </Group>
      {job.status === "writing" && (
        <div className={classes.details}>
          <WritingStream progress={job.progress} />
        </div>
      )}
      <Collapse id={detailsId} expanded={opened} keepMounted={false}>
        <QueueJobDetails job={job} profile={profile} reason={paused ? "" : job.reason} />
      </Collapse>
    </div>
  );
}

/**
 * A queue row: one job, or a set of several that one request queued together (an MCP `generate`
 * call of several, a split run), whose `members` are all its jobs, finished ones included.
 */
export type QueueEntry = {
  /** The job's ID, or the set's prefixed `set:`. */
  id: string;
  /** The rows it shows: unfinished and failed work. */
  jobs: QueueJob[];
  set?: { id: string; title: string; members: QueueJob[] };
};

/**
 * Rows for the `shown` jobs: those sharing a `group` with another of `all` as one entry, where its
 * first shown job is, titled from its first job's input; the rest each their own row.
 */
function groupedEntries(
  all: QueueJob[],
  shown: QueueJob[],
  group: (job: QueueJob) => string | undefined,
  title: (members: QueueJob[]) => string,
  keepSingle?: (id: string, members: QueueJob[]) => boolean,
): QueueEntry[] {
  const members = new Map<string, QueueJob[]>();
  for (const job of all) {
    const id = group(job);
    if (id) members.set(id, [...(members.get(id) || []), job]);
  }
  const groups = new Map<string, QueueEntry>();
  const entries: QueueEntry[] = [];
  for (const job of shown) {
    const id = group(job);
    const together = id ? members.get(id) : undefined;
    if (!id || !together || (together.length < 2 && !keepSingle?.(id, together))) {
      entries.push({ id: job.id, jobs: [job] });
      continue;
    }
    const entry = groups.get(id);
    if (entry) {
      entry.jobs.push(job);
      continue;
    }
    const created = {
      id,
      jobs: [job],
      set: { id, title: title(together), members: together },
    };
    groups.set(id, created);
    entries.push(created);
  }
  return entries;
}

/**
 * The queue's rows in dispatch order, with each set where its first shown job is.
 * Dream groups by media kind so its videos have their own place in the queue.
 */
export function queueEntries(
  all: QueueJob[],
  waiting?: string[],
  pausedGroups?: ReadonlySet<string>,
): QueueEntry[] {
  return groupedEntries(
    all,
    jobsInDispatchOrder(all, waiting),
    queueSetGroup,
    queueSetTitle,
    (id, members) =>
      Boolean(
        pausedGroups?.has(id) ||
        members.some((job) => pausedGroups?.has(queuePromptGroup(job) ?? "")),
      ),
  );
}

/**
 * A set's rows once opened: one per prompt, its Count's separate runs together, where the set has
 * several prompts; else each of its jobs.
 */
function promptEntries({ jobs, set }: QueueEntry, pausedGroups: ReadonlySet<string>) {
  const prompts = new Set(set!.members.map((job) => job.queueBatch ?? job.id)).size > 1;
  return groupedEntries(
    set!.members,
    jobs,
    (job) => {
      const group = queuePromptGroup(job);
      return group && (prompts || pausedGroups.has(group)) ? group : undefined;
    },
    (members) => queueJobTitle(members[0]),
    (group) => pausedGroups.has(group),
  );
}

/**
 * A set's group row: its title and progress, Stop for its unfinished work (or Retry Failed once
 * only failures remain), its handle moving its waiting work together, and its prompts or jobs
 * below once opened. A `prompt` row is one prompt's separate runs within a set.
 */
function QueueSetRow({
  clearable = false,
  entry,
  sortable,
  drag,
  fixed,
  row,
  pausedGroups,
  prompt = false,
}: {
  clearable?: boolean;
  entry: QueueEntry;
  sortable: boolean;
  drag?: QueueRowDrag;
  fixed?: boolean;
  row: (job: QueueJob) => ReactNode;
  pausedGroups: ReadonlySet<string>;
  prompt?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const jobsId = useId();
  const action = useQueueAction();
  const [retrying, setRetrying] = useState(false);
  const [confirming, setConfirming] = useState<"cancel" | "cancel-waiting">();
  const { id: group, title, members } = entry.set!;
  const paused = pausedGroups.has(group);
  const waiting = members.some((job) => pendingStatuses.has(job.status));
  const active = members.some((job) => activeStatuses.has(job.status));
  const scope = prompt ? "Prompt" : "Set";
  const stopLabel = confirming === "cancel-waiting" ? "Cancel Waiting" : `Stop ${scope}`;
  const act = (key: QueueAction["action"]) => action.mutateAsync({ id: "", group, action: key });
  const done = members.filter((job) => job.status === "completed").length;
  const total = members.filter((job) => job.status !== "cancelled").length;
  const failed = members.filter(failedForGood).map((job) => job.id);
  const retried = members.filter(retryable).map((job) => job.id);
  const unfinished = members.some((job) => !terminalStatuses.has(job.status) || job.retrying);
  const Kind = kindIcon(members[0], !unfinished && failed.length > 0);
  // The set's state as its leading unfinished job's: one running, else the first waiting.
  const lead =
    entry.jobs.find((job) => activeStatuses.has(job.status)) ??
    entry.jobs.find((job) => !terminalStatuses.has(job.status)) ??
    entry.jobs.find((job) => job.retrying);
  const { profiles } = useGenerationActions();
  const model = lead && queueProfile(lead, profiles).model;
  const reason = lead && jobReason(lead);
  const retryJobs = useTryAgain(members.flatMap((job) => job.items));
  const retry = async () => {
    setRetrying(true);
    await retryJobs(retried);
    setRetrying(false);
  };
  const retryButton = (
    <RowButton
      disabled={action.isPending}
      label="Retry Failed"
      icon={icons.retry}
      pending={retrying}
      onClick={() => void retry()}
    />
  );
  return (
    <div ref={drag?.elementRef} className={classes.row}>
      <Group wrap="nowrap" gap="sm" py="xs">
        <RowLead
          sortable={sortable}
          drag={drag}
          fixed={fixed}
          icon={Kind}
          alert={Kind === icons.failed}
        />
        <UnstyledButton
          className={classes.toggle}
          aria-expanded={opened}
          aria-controls={jobsId}
          onClick={() => setOpened((open) => !open)}
        >
          <Group wrap="nowrap" gap="sm">
            <Stack gap={2} flex={1} miw={0}>
              <Text size="sm" lineClamp={2}>
                {title}
              </Text>
              <Text size="xs" c="dimmed" lineClamp={1}>
                {[
                  `${done} of ${total} Done`,
                  failed.length && `${failed.length} Failed`,
                  paused && "Paused",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {lead && (
                <>
                  <Text size="xs" c="dimmed" lineClamp={2}>
                    {jobStatus(lead, { model })}
                  </Text>
                  {reason && (
                    <Text size="xs" c="dimmed" lineClamp={2} title={reason}>
                      {reason}
                    </Text>
                  )}
                </>
              )}
              {unfinished && (
                <Progress aria-hidden value={(100 * (done + failed.length)) / total} size="xs" />
              )}
            </Stack>
            <ChevronDown
              size={16}
              aria-hidden
              className={classes.chevron}
              data-opened={opened || undefined}
            />
          </Group>
        </UnstyledButton>
        {(unfinished || paused) && (
          <Menu position="bottom-end">
            <PopupTooltip label={`${scope} Actions`}>
              <Menu.Target>
                <ActionIcon
                  aria-label={`${scope} Actions`}
                  variant="subtle"
                  color="gray"
                  disabled={action.isPending || retrying}
                >
                  <icons.more size={16} />
                </ActionIcon>
              </Menu.Target>
            </PopupTooltip>
            <Menu.Dropdown>
              {(waiting || paused) && (
                <Menu.Item
                  leftSection={paused ? <icons.resume size={16} /> : <icons.pause size={16} />}
                  onClick={() => void act(paused ? "resume" : "pause").catch(() => undefined)}
                >
                  {paused ? "Resume" : "Pause"}
                </Menu.Item>
              )}
              {(waiting || paused) && unfinished && <Menu.Divider />}
              {waiting && active && (
                <Menu.Item
                  color="red"
                  leftSection={<icons.cancelWaiting size={16} />}
                  onClick={() => setConfirming("cancel-waiting")}
                >
                  Cancel Waiting
                </Menu.Item>
              )}
              {unfinished && (
                <Menu.Item
                  color="red"
                  leftSection={<icons.stop size={16} />}
                  onClick={() => setConfirming("cancel")}
                >
                  Stop {scope}
                </Menu.Item>
              )}
            </Menu.Dropdown>
          </Menu>
        )}
        {!unfinished && failed.length > 0 && (
          <>
            {retried.length > 0 && retryButton}
            {clearable && !opened && (
              <RowButton
                disabled={retrying}
                label="Clear Failed"
                name="Clear Failed Set"
                icon={icons.clearFailed}
                pending={action.isPending}
                onClick={() =>
                  action.mutate({ id: "", set: group.slice("set:".length), action: "clear-failed" })
                }
              />
            )}
          </>
        )}
      </Group>
      <ConfirmDialog
        opened={confirming !== undefined}
        title={stopLabel}
        action={confirming === "cancel-waiting" ? "Cancel Waiting" : "Stop"}
        pending={action.isPending}
        onClose={() => setConfirming(undefined)}
        onConfirm={() =>
          act(confirming!)
            .then(() => setConfirming(undefined))
            .catch(() => undefined)
        }
      >
        {confirming === "cancel-waiting"
          ? "Cancel the waiting generations in this group. Running generations will finish."
          : "Cancel waiting generations and stop running generations in this group."}
      </ConfirmDialog>
      <Collapse id={jobsId} expanded={opened} keepMounted={false}>
        <div className={classes.set}>
          {promptEntries(entry, pausedGroups).map((part) =>
            part.set ? (
              <QueueSetRow
                key={part.id}
                entry={part}
                sortable={false}
                row={row}
                pausedGroups={pausedGroups}
                prompt
              />
            ) : (
              row(part.jobs[0])
            ),
          )}
          {unfinished && retried.length > 0 && (
            <Group justify="end" py="xs">
              {retryButton}
            </Group>
          )}
        </div>
      </Collapse>
    </div>
  );
}
const downloadStatus: Record<string, string> = {
  downloading: "Downloading",
  failed: "Failed",
  paused: "Stopped",
  queued: "Queued",
};
/**
 * A model download's row: its file, how far it got, Stop, Resume or Retry, and Discard for a
 * partial file, which confirms.
 */
function DownloadRow({ item }: { item: ModelDownload }) {
  const action = useDownloadAction();
  const [discarding, setDiscarding] = useState(false);
  const can = downloadActions(item);
  const name = item.label || item.file;
  const percent =
    item.status === "downloading" && item.totalBytes
      ? `${Math.floor((100 * (item.receivedBytes || 0)) / item.totalBytes)}%`
      : "";
  const size = item.receivedBytes
    ? `${formatBytes(item.receivedBytes)}${item.totalBytes ? ` of ${formatBytes(item.totalBytes)}` : ""}`
    : "";
  const pending = (kind: "stop" | "start" | "discard") =>
    action.isPending && action.variables?.action === kind;
  return (
    <div className={classes.row} role="group" aria-label={`Download ${name}`}>
      <Group wrap="nowrap" gap="sm" py="xs">
        <RowLead sortable={false} icon={icons.download} alert={item.status === "failed"} />
        <Stack gap={2} flex={1} miw={0}>
          <Text size="sm" truncate>
            {name}
          </Text>
          <Text size="xs" c={item.status === "failed" ? "red" : "dimmed"} lineClamp={2}>
            {[downloadStatus[item.status] || item.status, percent, size, item.error]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </Stack>
        {can.discard && (
          <RowButton
            label="Discard"
            icon={icons.delete}
            pending={pending("discard")}
            onClick={() => setDiscarding(true)}
          />
        )}
        {can.start && (
          <RowButton
            label={item.status === "paused" ? "Resume" : "Retry"}
            icon={item.status === "paused" ? icons.resume : icons.retry}
            pending={pending("start")}
            onClick={() => action.mutate({ item, action: "start" })}
          />
        )}
        {can.stop && (
          <RowButton
            label="Stop"
            icon={icons.stop}
            pending={pending("stop")}
            onClick={() => action.mutate({ item, action: "stop" })}
          />
        )}
      </Group>
      <ConfirmDialog
        opened={discarding}
        title="Discard Download"
        action="Discard"
        pending={pending("discard")}
        onClose={() => setDiscarding(false)}
        onConfirm={() =>
          action
            .mutateAsync({ item, action: "discard" })
            .then(() => setDiscarding(false))
            // The MutationCache notification reports a failure; the dialog stays open to retry.
            .catch(() => undefined)
        }
      >
        Studio deletes the part of {name} downloaded so far; downloading it again starts from the
        beginning.
      </ConfirmDialog>
    </div>
  );
}
function ClearJob({ job }: { job: QueueJob }) {
  const action = useQueueAction(job.id);
  return (
    <Tooltip label="Clear">
      <ActionIcon
        aria-label="Clear"
        variant="subtle"
        color="gray"
        disabled={action.isPending}
        onClick={() => action.mutate({ id: job.id, action: "clear" })}
      >
        <icons.clear size={16} />
      </ActionIcon>
    </Tooltip>
  );
}
const bulk = {
  "cancel-all": {
    label: "Stop All",
    title: "Stop All Generations",
  },
  "clear-failed": {
    label: "Clear Failed",
    icon: icons.clearFailed,
    title: "Clear Failed Generations",
    text: "Failed generations leave the queue. Their records stay in the gallery and can still be retried.",
  },
} as const;
/** The queue's own actions on its heading's row. */
export function QueueActions() {
  const queue = useQueue();
  const action = useQueueAction();
  // Only Stop All's own request spins it, not Pause or Clear Failed.
  const stoppingAll =
    useIsMutating({
      mutationKey: queueActionKey,
      predicate: (mutation) => (mutation.state.variables as QueueAction)?.action === "cancel-all",
    }) > 0;
  const everyone = usePausesEveryone();
  const [confirming, setConfirming] = useState<keyof typeof bulk>();
  const failed = (queue.data?.jobs ?? []).filter(failedForGood);
  const retryJobs = useTryAgain(failed.flatMap((job) => job.items));
  const [retrying, setRetrying] = useState(false);
  if (!queue.data) return null;
  const jobs = shownJobs(queue.data.jobs);
  // An empty queue offers its Resume in the empty state instead.
  if (!jobs.length) return null;
  const pause = pauseControl(queue.data.paused, everyone);
  // Stop All leaves Dream's work to Dream's own pause.
  const stopping = jobs.filter((job) => !job.dream && !terminalStatuses.has(job.status)).length;
  const dreaming = jobs.some((job) => job.dream && !terminalStatuses.has(job.status));
  const text = {
    "cancel-all": [
      `Studio stops your ${plural(stopping, "unfinished generation")}.`,
      "Results already saving are kept.",
      dreaming ? "Dream's work waits for Dream's own pause." : "",
    ]
      .filter(Boolean)
      .join(" "),
    "clear-failed": bulk["clear-failed"].text,
  };
  const retryAll = async () => {
    setRetrying(true);
    await retryJobs(failed.filter(retryable).map((job) => job.id));
    setRetrying(false);
  };
  const queueAction = (label: string, Icon: LucideIcon, onClick: () => void, pending = false) => (
    <Tooltip key={label} label={label}>
      <ActionIcon
        aria-label={label}
        variant="subtle"
        color="gray"
        disabled={action.isPending || retrying || pending}
        onClick={onClick}
      >
        <Icon size={16} />
      </ActionIcon>
    </Tooltip>
  );
  return (
    // At the end of the heading it shares: beside the title, or beside the phone drawer's Close.
    <Group gap={4} wrap="nowrap" justify="flex-end">
      {failed.length > 0 &&
        queueAction(bulk["clear-failed"].label, bulk["clear-failed"].icon, () =>
          setConfirming("clear-failed"),
        )}
      {failed.some(retryable) &&
        queueAction("Retry Failed", icons.retry, () => void retryAll(), retrying)}
      {queueAction(pause.label, pause.held ? icons.resume : icons.pause, () =>
        pause.actions.forEach((key) => action.mutate({ id: "", action: key })),
      )}
      {stopping > 0 && (
        <Tooltip label="Stop All">
          <ActionIcon
            aria-label="Stop All"
            variant="subtle"
            color="gray"
            disabled={stoppingAll}
            onClick={() => setConfirming("cancel-all")}
          >
            <icons.stop size={16} aria-hidden />
          </ActionIcon>
        </Tooltip>
      )}
      <ConfirmDialog
        opened={confirming !== undefined}
        title={confirming ? bulk[confirming].title : ""}
        action={confirming ? bulk[confirming].label : ""}
        pending={action.isPending}
        onClose={() => setConfirming(undefined)}
        onConfirm={() =>
          action
            .mutateAsync({ id: "", action: confirming! })
            .then(() => setConfirming(undefined))
            // The MutationCache notification reports a failure; the dialog stays open to retry.
            .catch(() => undefined)
        }
      >
        {confirming && text[confirming]}
      </ConfirmDialog>
    </Group>
  );
}
const shownJobs = (jobs: QueueJob[]) =>
  jobs.filter((job) => !["completed", "cancelled"].includes(job.status));
// In single-user mode the account's own pause already holds everything.
function usePausesEveryone() {
  const multiUser = useAccount().data?.mode === "multi-user";
  return useIsAdmin() && multiUser;
}
/**
 * The queue's one Pause: an administrator of a multi-user Studio holds every account's work, their
 * own included; anyone else holds their own. Resume releases whichever holds the account's work.
 */
function pauseControl(paused: QueuePause, everyone: boolean) {
  const held = paused.mine || (everyone && paused.all);
  const actions: QueueAction["action"][] = held
    ? [paused.mine && "resume", everyone && paused.all && "resume-all"].filter(
        (key): key is QueueAction["action"] => Boolean(key),
      )
    : [everyone ? "pause-all" : "pause"];
  return { held, label: held ? "Resume" : "Pause", actions };
}
/** The account's work, then an administrator's model downloads (`useModelDownloads`). */
export function Queue({
  downloads,
  onOpenItem,
}: {
  downloads: ModelDownload[];
  /** Called as a row opens its gallery item or the composer, leaving the queue. */
  onOpenItem?: () => void;
}) {
  const queue = useQueue();
  const action = useQueueAction();
  const everyone = usePausesEveryone();
  // Loads dragging ahead of a second waiting item, so the rows aren't replaced when it arrives.
  useEffect(() => void loadSortable(), []);
  if (queue.error) return <Alert color="red">{queue.error.message}</Alert>;
  if (queue.isPending) return <LoadingState label="Loading Queue" fill />;
  const { paused, jobs: saved, queueOrder, queueMoveGroups } = queue.data;
  const jobs = shownJobs(saved);
  if (!jobs.length && !downloads.length) {
    // An empty queue still offers the one action that lets work start again.
    const pause = pauseControl(paused, everyone);
    return (
      <EmptyState
        fill
        action={
          pause.held && (
            <Button
              variant="default"
              disabled={action.isPending}
              onClick={() => pause.actions.forEach((key) => action.mutate({ id: "", action: key }))}
            >
              Resume
            </Button>
          )
        }
      >
        The queue is empty.
      </EmptyState>
    );
  }
  const pausedGroups = new Set(queue.data.pausedGroups);
  const entries = queueEntries(saved, queueOrder, pausedGroups);
  const groups = new Map<string, QueueEntry[]>();
  const groupByEntry = new Map<QueueEntry, { group: string; index: number }>();
  for (const entry of entries) {
    const group = moveGroup(entry.jobs, queueMoveGroups);
    if (group === undefined) continue;
    const rows = groups.get(group) ?? [];
    groupByEntry.set(entry, { group, index: rows.length });
    rows.push(entry);
    groups.set(group, rows);
  }
  for (const [group, rows] of groups) if (rows.length < 2) groups.delete(group);
  const waitingRows = new Set(entries.filter((entry) => entry.jobs.some(movableJob)));
  const jobRow = (job: QueueJob, drag?: QueueRowDrag, handle = false, fixed = false) => (
    <QueueRow
      key={job.id}
      job={job}
      sortable={handle}
      drag={drag}
      fixed={fixed}
      onOpenItem={onOpenItem}
    />
  );
  const row = (entry: QueueEntry, drag?: QueueRowDrag) => {
    const sortable = groups.has(groupByEntry.get(entry)?.group ?? "");
    const fixed = !sortable && waitingRows.size > 1 && waitingRows.has(entry);
    return entry.set ? (
      <QueueSetRow
        key={entry.id}
        clearable={
          entry.set.id.startsWith("set:") &&
          queue.data.clearableFailedSets?.includes(entry.set.id.slice("set:".length))
        }
        pausedGroups={pausedGroups}
        entry={entry}
        sortable={sortable}
        fixed={fixed}
        drag={drag}
        row={(job) => jobRow(job)}
      />
    ) : (
      jobRow(entry.jobs[0], drag, sortable, fixed)
    );
  };
  function move(entry: QueueEntry, destination: QueueEntry, after: boolean) {
    const waiting = destination.jobs.filter(movableJob);
    const beside = (after ? waiting.at(-1) : waiting[0])?.id;
    if (!beside) return;
    action.mutate({
      id: entry.set ? "" : entry.id,
      set: entry.set?.id.slice("set:".length),
      action: "move",
      move: { beside, after },
    });
  }
  return (
    <Stack gap={0} aria-label="Queue">
      {paused.all && !everyone && (
        <Text size="xs" c="dimmed" py="xs">
          An administrator has paused the queue.
        </Text>
      )}
      {groups.size ? (
        <Suspense fallback={entries.map((entry) => row(entry))}>
          <SortableQueue
            entries={entries}
            groups={groups}
            groupByEntry={groupByEntry}
            row={row}
            onMove={move}
          />
        </Suspense>
      ) : (
        entries.map((entry) => row(entry))
      )}
      {downloads.map((item) => (
        <DownloadRow key={`${item.folder}/${item.file}`} item={item} />
      ))}
    </Stack>
  );
}
