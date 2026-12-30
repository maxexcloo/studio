import { Pause, Play, RotateCcw, Trash2 } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { count, dateTime, timeLabel } from "../../lib/values/format";
import {
  type DreamKind,
  type DreamState,
  useDreamState,
  usePause,
  useResetLimit,
  useWithdrawFailed,
} from "../../queries/dream";
import { useQueueState } from "../../queries/jobs";
import { Confirm } from "../../ui/dialogs/confirm";
import { Icon } from "../../ui/marks/icon";
import { Meter } from "../../ui/marks/progress";
import { HeaderAction, type MenuItem } from "../../ui/menus/menu";

const KINDS = [
  { kind: "image", label: "Images" },
  { kind: "video", label: "Videos" },
] as const;

const STATUS: Record<string, string> = {
  exploring: "Exploring",
  learning: "Making Something",
  offline: "Waiting for Models",
  quota_reached: "Limit Reached",
  waiting: "Waiting to Run",
};

const sameDay = (t: number) => new Date(t).toDateString() === new Date().toDateString();

/** What Dream is doing or why it waits, an administrator's pause for every account (`held`) first, with when it resumes where known, such as "Limit Reached · Resumes 11:00". */
export function statusOf(state: DreamState, held = state.held) {
  if (state.locked?.includes("paused")) return "Off for Everyone";
  if (held) return "Paused by an Administrator";
  if (state.paused) return "Paused";
  const reason = state.error || STATUS[state.status] || STATUS.waiting;
  const at = state.resumesAt;
  return at > Date.now()
    ? `${reason} · Resumes ${sameDay(at) ? timeLabel(at) : dateTime(at)}`
    : reason;
}

/** The kinds Dream makes, each within a daily limit; a limit of 0 makes none. */
const kinds = (state: DreamState) =>
  KINDS.filter((k) => state[k.kind].limit > 0).map((k) => ({
    ...k,
    q: state[k.kind],
  }));

/** Today's share of a kind's cards from each source of the mix that gave any, or nothing before its first. */
const shares = (state: DreamState, kind: DreamKind) => {
  const s = state.today?.[kind];
  const total = s ? s.comparison + s.existing + s.new : 0;
  if (!s || !total) return "";
  return [
    ["Comparisons", s.comparison] as const,
    ["Gallery", s.existing] as const,
    ["New", s.new] as const,
  ]
    .filter(([, n]) => n)
    .map(([label, n]) => `${label} ${Math.round((n / total) * 100)}%`)
    .join(" · ");
};

/**
 * What Dream made in the cloud today and, while the provider's quota keeps it to local models, until
 * when, for an account with a cloud model to use.
 */
const cloudLine = (c: NonNullable<DreamState["cloud"]>) => {
  const held = c.resetsAt
    ? ` · Running Locally Until ${dateTime(Date.parse(c.resetsAt))}`
    : " · Running Locally";
  return `Cloud ${c.today} Today${c.held ? held : ""}`;
};

/**
 * Dream's status atop its menu: what it is doing with how many cards are on the way, beside Pause or
 * Resume; each kind's use of its daily limit today as a bar, over its share from each source; then
 * its cloud work.
 */
export function DreamStatus() {
  const state = useDreamState();
  // Studio tells every account of the hold with its queue's state.
  const queue = useQueueState();
  const pause = usePause();
  return (
    <div class="flex w-72 max-w-full flex-col gap-3 text-xs text-muted tabular-nums">
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0">
          <p class="text-sm font-medium text-foreground">
            {statusOf(state.data, queue.data?.dreamHeld)}
          </p>
          <Show when={state.data.pending}>
            <p>{state.data.pending} on the Way</p>
          </Show>
        </div>
        {/* The account's own, which stands once Dream resumes for everyone; none where the override decides. */}
        <Show when={!state.data.locked?.includes("paused")}>
          <HeaderAction
            label={state.data.paused ? "Resume" : "Pause"}
            icon={<Icon of={state.data.paused ? Play : Pause} class="fill-current" />}
            onSelect={() => pause.mutate(!state.data.paused)}
          />
        </Show>
      </div>
      <For each={kinds(state.data)} keyed={(k) => k.kind}>
        {(k) => (
          <div class="flex flex-col gap-1">
            <p class="flex justify-between gap-3">
              <span class="text-foreground">{k().label}</span>
              <span>{`${k().q.used} of ${k().q.limit}`}</span>
            </p>
            <Meter value={k().q.used} max={k().q.limit} label={`${k().label} Today`} />
            <Show when={k().kind === "video" && k().q.lent}>
              {(n) => <p>{n()} Lent to Images While Videos Wait Unseen</p>}
            </Show>
            <Show when={shares(state.data, k().kind)}>{(line) => <p>{line()}</p>}</Show>
          </div>
        )}
      </For>
      <Show when={state.data.cloud}>{(c) => <p>{cloudLine(c())}</p>}</Show>
    </div>
  );
}

/**
 * The menu's rows for what Dream's status calls for: `resets`, Reset Limit for a kind at its daily
 * limit, unless the administrator's ceiling is reached, and `withdrawal`, a red Withdraw Failed at
 * the menu's foot while cards have failed, with the dialog that confirms it.
 */
export function useStatusActions() {
  const state = useDreamState();
  const reset = useResetLimit();
  const withdraw = useWithdrawFailed();
  const [confirming, setConfirming] = createSignal(false);
  const failed = () => state.data.counts.image.failed + state.data.counts.video.failed;
  const resets = (): MenuItem[] =>
    kinds(state.data)
      .filter((k) => k.q.used >= k.q.limit && k.q.admitted < k.q.ceiling)
      .map((k) => ({
        label: `Reset ${k.kind === "image" ? "Image" : "Video"} Limit`,
        description: "Lifts today's limit.",
        icon: <Icon of={RotateCcw} />,
        onSelect: () => reset.mutate(k.kind as DreamKind),
      }));
  const withdrawal = (): MenuItem[] =>
    failed()
      ? [
          {
            label: "Withdraw Failed…",
            hint: String(failed()),
            icon: <Icon of={Trash2} />,
            danger: true,
            divider: true,
            onSelect: () => setConfirming(true),
          },
        ]
      : [];
  const confirm = () => (
    <Confirm
      open={confirming()}
      onOpenChange={setConfirming}
      title="Withdraw Failed Cards"
      action="Withdraw"
      danger
      onConfirm={() => withdraw.mutate()}
    >
      <p>
        Takes {count(failed(), "failed card")} out of Dream for good, rather than retrying them.
      </p>
    </Confirm>
  );
  return { resets, withdrawal, confirm };
}
