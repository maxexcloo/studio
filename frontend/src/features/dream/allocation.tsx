import { createSignal, For, Show } from "solid-js";

import type { DreamState } from "../../data/plugins/dream/queries";
import { dateTime, timeLabel } from "../../lib/format";
import { count } from "../../lib/format";
import {
  useDreamState,
  useResetLimit,
  useWithdrawFailed,
  type DreamKind,
} from "../../queries/dream";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Progress } from "../../ui/progress";
import { Sheet } from "../../ui/sheet";
import { setStatusOpen, statusOpen } from "./state";

const KINDS = [
  { kind: "image", label: "Images", on: "images" },
  { kind: "video", label: "Videos", on: "videos" },
] as const;

const STATUS: Record<string, string> = {
  exploring: "Exploring",
  learning: "Making Something",
  offline: "Waiting for Models",
  quota_reached: "Limit Reached",
  waiting: "Waiting for the Queue",
};

const sameDay = (t: number) => new Date(t).toDateString() === new Date().toDateString();

/** What Dream is doing or why it waits, with when it resumes where known, such as "Cloud Limit Reached · Resumes 11:00". */
export function statusOf(state: DreamState) {
  if (state.paused) return "Paused";
  const reason = state.error || STATUS[state.status] || STATUS.waiting;
  const at = state.resumesAt;
  return at > Date.now()
    ? `${reason} · Resumes ${sameDay(at) ? timeLabel(at) : dateTime(at)}`
    : reason;
}

/** Lifts today's limit for one kind. */
export function ResetLimit(props: { kind: DreamKind }) {
  const reset = useResetLimit();
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={reset.isPending}
      onClick={() => reset.mutate(props.kind)}
    >
      Reset Limit
    </Button>
  );
}

/** What Dream is doing and how much of each kind's daily limit is used, with Reset Limit unless the administrator's ceiling is reached; the kind switch counts the cards ready. */
export function DreamStatus() {
  const state = useDreamState();
  const kinds = () =>
    KINDS.filter(
      (k) =>
        state.data.effective[k.on] &&
        (state.data[k.kind].limit > 0 || state.data[k.kind].unlimited),
    ).map((k) => {
      const q = state.data[k.kind];
      return {
        ...k,
        q,
        hard: !q.unlimited && q.admitted >= q.ceiling,
        capped: !q.unlimited && q.used >= q.limit,
      };
    });
  return (
    <Sheet open={statusOpen()} onOpenChange={setStatusOpen} title="Dream Status" placement="right">
      <div class="space-y-5">
        <p class="text-sm text-muted">{statusOf(state.data)}</p>
        <For each={kinds()}>
          {(k) => (
            <div class="space-y-2">
              <div class="flex items-baseline gap-2 text-sm">
                <span class="flex-1 font-medium">{k.label}</span>
                <span class="text-muted tabular-nums">
                  {k.q.unlimited ? `${k.q.used} today` : `${k.q.used} of ${k.q.limit} today`}
                </span>
              </div>
              <Show when={!k.q.unlimited}>
                <Progress
                  label={`${k.label} Allocation`}
                  value={k.hard ? 100 : Math.min(100, (k.q.used / k.q.limit) * 100)}
                />
              </Show>
              <Show when={k.hard}>
                <p class="text-xs text-muted">Admin's daily limit reached.</p>
              </Show>
              <Show when={k.capped && !k.hard}>
                <div class="flex justify-end">
                  <ResetLimit kind={k.kind} />
                </div>
              </Show>
            </div>
          )}
        </For>
        <WithdrawFailed />
      </div>
    </Sheet>
  );
}

/** How many cards failed, with Withdraw Failed to take them all out of the deck; hidden while none has. */
function WithdrawFailed() {
  const state = useDreamState();
  const withdraw = useWithdrawFailed();
  const [confirming, setConfirming] = createSignal(false);
  const failed = () => state.data.counts.image.failed + state.data.counts.video.failed;
  return (
    <Show when={failed()}>
      <div class="flex items-center gap-2 text-sm">
        <span class="flex-1 text-muted">{count(failed(), "failed card")}</span>
        <Button
          size="sm"
          variant="secondary"
          disabled={withdraw.isPending}
          onClick={() => setConfirming(true)}
        >
          Withdraw Failed
        </Button>
      </div>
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
    </Show>
  );
}
