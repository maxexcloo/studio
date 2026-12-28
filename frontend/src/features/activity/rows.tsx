import { useNavigate } from "@solidjs/router";
import {
  AudioLines,
  CircleAlert,
  Film,
  Image,
  Pause,
  Play,
  Repeat2,
  RotateCw,
  Square,
  X,
} from "lucide";
import { For, Show } from "solid-js";

import type { StoreHeldModel, StoreJob } from "../../api/types.gen";
import { duration, elapsed } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import {
  useCancel,
  usePauseGroup,
  usePreviews,
  useRetry,
  useRetrySmaller,
  useRunLocally,
} from "../../queries/jobs";
import { makes, useModelName, useModels, useModelTimes } from "../../queries/models";
import { Button } from "../../ui/button";
import { GeneratingPreview } from "../../ui/generating-preview";
import { RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { type MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { Progress } from "../../ui/progress";
import { Grip, MoveButtons, moveItems, type Drag, type MoveActions } from "../../ui/reorder";
import { TextLink } from "../../ui/text-link";
import { toast } from "../../ui/toast";
import { composerKind, fromJob } from "../composer/draft";
import { ABOUT } from "../gallery/about";
import { useOriginThread } from "../viewer/origin";
import { pauseRun } from "./about";
import {
  heading,
  jobTitle,
  runJobTitle,
  runState,
  runTime,
  slow,
  timeLeft,
  useNow,
  type Entry,
} from "./model";
import { Sent } from "./sent";
import { speedLabel, useSpeedItem } from "./speed";

/** Shared context for rows: which runs are paused and which models are held in one, places in line and wait estimates. */
export type RowContext = {
  held: number[];
  heldModels: StoreHeldModel[];
  line: Map<number, number>;
  wait: Map<number, number>;
  paused: boolean;
  close: () => void;
  /** Which rows are open, kept by the panel so a row its group remounts stays open. */
  open: (id: number) => boolean;
  toggle: (id: number) => void;
  /** Which sections, headings and runs are folded, by key, and folding or unfolding one. */
  folded: (key: string) => boolean;
  fold: (key: string) => void;
};

const LEAD = "grid size-10 shrink-0 place-items-center overflow-hidden rounded-sm";
/** A row's leading square: the live preview, the place in line or the failure mark. */
function Lead(props: { job: StoreJob; place?: number }) {
  const previews = usePreviews(() => props.job.id);
  return (
    <Show
      when={props.job.status !== "failed"}
      fallback={
        <span class={[LEAD, "bg-danger/10 text-danger"]}>
          <Icon of={CircleAlert} class="size-5" />
        </span>
      }
    >
      <span class={[LEAD, "relative bg-default text-sm text-muted tabular-nums"]}>
        <Show
          when={
            props.job.status === "running" || (props.job.status === "cancelling" && previews()[0])
          }
          fallback={
            <Show
              when={props.place}
              fallback={
                <Icon
                  of={
                    props.job.kind === "video"
                      ? Film
                      : props.job.kind === "audio"
                        ? AudioLines
                        : Image
                  }
                  class="size-5"
                />
              }
            >
              {props.place}
            </Show>
          }
        >
          <GeneratingPreview src={previews()[0]} />
        </Show>
      </span>
    </Show>
  );
}

/**
 * One job as a record row: a lead, its title, one detail line (model, why it waits, origin), one
 * trailing action (Stop, Retry or the reorder grip) and its menu; beneath, its progress or a plain
 * failure, and once opened what was sent and the error as reported. In a run it is titled by what
 * tells it from the run's other jobs.
 */
export function JobRow(props: {
  job: StoreJob;
  ctx: RowContext;
  run?: Entry;
  /** Whether the run's jobs share GPUs in different ways, so each says its own. */
  mixed?: boolean;
  drag?: Drag;
  move?: MoveActions;
}) {
  const models = useModels(),
    named = useModelName();
  const previews = usePreviews(() => props.job.id);
  const cancel = useCancel(),
    retry = useRetry(),
    pause = usePauseGroup(),
    speed = useSpeedItem(),
    runLocally = useRunLocally(),
    smaller = useRetrySmaller();
  const times = useModelTimes();
  const typical = () => times.data?.[job().model];
  const navigate = useNavigate();
  const job = () => props.job;
  const held = () => props.ctx.held.includes(job().groupId);
  // Its model is held in this run, which the run's heading says why.
  const stuck = () =>
    props.ctx.heldModels.some((h) => h.group === job().groupId && h.model === job().model);
  const queued = () => job().status === "queued";
  const live = () => job().status === "running" || job().status === "cancelling";
  const failed = () => job().status === "failed";
  const now = useNow(() => live() || (failed() && !!job().retryAt));
  const open = () => props.ctx.open(job().id);
  // A failed cloud video may be made again on a local video model, which Studio picks.
  const localVideo = () =>
    failed() &&
    job().retryable &&
    job().provider === "cloud" &&
    job().kind === "video" &&
    models.data?.some((m) => makes(m, "video"));
  const shrinks = () =>
    failed() && job().retryable && job().requestSummary?.size && job().errorCode === "memory";
  const place = () => (queued() ? props.ctx.line.get(job().id) : undefined);
  const model = () => models.data?.find((m) => m.id === job().model);
  const name = () => named(job().model);
  const steps = () => job().requestSummary?.steps ?? model()?.capabilities.defaultSteps ?? 20;
  const loading = () => model()?.state === "loading";
  const retryIn = () => Math.max(0, Math.round(((job().retryAt ?? 0) - now()) / 1000));
  const title = () => (props.run ? runJobTitle(props.run, job(), name()) : jobTitle(job()));
  const reason = () => queued() && (job().waiting || (loading() && "Loading Model"));
  const canStart = () => queued() && !held() && !stuck() && !props.ctx.paused;
  const waitIn = () => {
    if (!canStart()) return undefined;
    const secs = props.ctx.wait.get(job().id);
    return secs && secs > 0 ? `Starts in ~${duration(secs)}` : undefined;
  };
  // Closed, a phone's waiting row keeps to one detail line, but a reason to wait still shows whole.
  const brief = () => queued() && !desktop() && !open();
  const usual = () => canStart() && !brief() && typical() && `Usually ${elapsed(typical()!)}`;
  // A job of its own says who asked for it, where a run's row says so above. Dream sits under its own bucket heading.
  const from = () => [job().origin === "dream" ? "" : heading(job()), job().originDetail];
  const originThread = useOriginThread();
  // It opens where it was made, as a run's heading does, from a line of its own.
  const thread = () => {
    const t = props.run ? undefined : originThread(job());
    return t?.href.startsWith("/") ? t : undefined;
  };
  const asker = () => (props.run || thread() ? [] : from());
  const line = (parts: (string | number | false | undefined)[]) =>
    parts.filter(Boolean).join(" · ");
  const gpuMode = () => speedLabel(job(), !!model()?.twoWays);
  const meta = () =>
    line([
      // A run names its model in its heading, or in each row's title where it compares models, so
      // only a job that switched names its own; a reason to wait takes the model's place, so a
      // phone shows it whole.
      (!props.run || (!props.run.comparison && job().model !== props.run.model)) &&
        !reason() &&
        name(),
      reason(),
      waitIn(),
      (!props.run || props.mixed) && gpuMode(),
      queued() && (held() || stuck()) && "Paused",
      failed() && job().retryAt && (retryIn() ? `Retrying in ${duration(retryIn())}` : "Retrying…"),
      ...(usual() || (brief() && reason()) ? [] : asker()),
    ]);
  // With how long it usually takes, one line is too long, so that and who asked take a second.
  const about = () => usual() && line([usual(), ...asker()]);
  const edit = () =>
    void fromJob(job()).then(
      () => {
        props.ctx.close();
        navigate("/create");
      },
      () => toast.error("Couldn't open the job in the composer."),
    );
  const editItem = (): MenuItem[] =>
    composerKind(job().kind)
      ? [
          {
            label: "Recreate in Composer",
            description: ABOUT.toComposer,
            icon: <Icon of={Repeat2} />,
            onSelect: edit,
          },
        ]
      : [];
  const menu = (): MenuItem[] =>
    queued()
      ? [
          ...editItem(),
          ...(editItem().length ? group(moveItems(props.move)) : moveItems(props.move)),
          {
            // A job of its own is no run.
            label: `${held() ? "Resume" : "Pause"}${props.run ? " Run" : ""}`,
            divider: editItem().length > 0 || moveItems(props.move).length > 0,
            description: pauseRun(held()),
            icon: <Icon of={held() ? Play : Pause} class="fill-current" />,
            onSelect: () => pause.mutate({ group: job().groupId, paused: !held() }),
          },
          // A run's Speed is in its heading's menu.
          ...(props.run ? [] : speed([job()])),
          {
            label: "Stop",
            icon: <Icon of={Square} class="fill-current" />,
            danger: true,
            divider: true,
            onSelect: () => cancel.mutate(job().id),
          },
        ]
      : failed()
        ? [
            ...editItem(),
            {
              label: "Clear",
              icon: <Icon of={X} />,
              divider: editItem().length > 0,
              onSelect: () => cancel.mutate(job().id),
            },
          ]
        : [
            ...editItem(),
            {
              label: "Stop",
              icon: <Icon of={Square} class="fill-current" />,
              danger: true,
              divider: editItem().length > 0,
              disabled: job().status === "cancelling",
              onSelect: () => cancel.mutate(job().id),
            },
          ];
  const trailing = () => (
    <Show
      when={live()}
      fallback={
        <Show
          when={failed()}
          fallback={
            // A phone's grip has room of its own around it, so the name takes the gaps beside it.
            <div class="flex shrink-0 items-center max-md:-mr-1 max-md:-ml-3">
              <Show when={desktop()}>
                <MoveButtons label="Job" move={props.move} />
              </Show>
              <Show when={props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
            </div>
          }
        >
          <Show when={job().retryable}>
            <Button size="sm" variant="ghost" label="Retry" onClick={() => retry.mutate(job().id)}>
              <Icon of={RotateCw} />
            </Button>
          </Show>
        </Show>
      }
    >
      <Button
        size="sm"
        variant="ghost"
        label={job().status === "cancelling" ? "Stopping" : "Stop"}
        disabled={job().status === "cancelling"}
        onClick={() => cancel.mutate(job().id)}
      >
        <Icon of={Square} class="fill-current" />
      </Button>
    </Show>
  );

  return (
    <div
      data-activity-job={props.job.id}
      // Rows out of view skip style and layout, so a long queue closes, and fills in, as lightly as a short one.
      style={{
        "content-visibility": "auto",
        "contain-intrinsic-size": "auto 4.5rem",
      }}
      data-order={props.drag?.at()}
    >
      <RecordRow
        name={title()}
        meta={
          <>
            <span class={["block empty:hidden", brief() && !reason() && "truncate"]}>{meta()}</span>
            <span class="block empty:hidden">{about()}</span>
            <Show when={failed()}>
              <span class="block text-danger">{job().error}</span>
            </Show>
            <span class="block empty:hidden">{job().fallback}</span>
            <Show when={job().enhanceSkipped}>
              <span class="block">Enhance failed, so the prompt ran as written.</span>
            </Show>
            <Show when={place()}>{(n) => <span class="sr-only">, #{n()} in Line</span>}</Show>
          </>
        }
        lead={
          // The title leads the row's name; its place in line follows the detail line.
          <span aria-hidden="true" class="contents">
            <Lead job={job()} place={place()} />
          </span>
        }
        expanded={open()}
        oneLine
        wrapMeta
        onOpen={() => props.ctx.toggle(job().id)}
        trailing={trailing()}
        menu={menu()}
      />
      <div class="space-y-1.5 pb-2 pl-13 empty:hidden">
        <Show when={thread()}>
          {(t) => (
            <p class="truncate text-xs text-muted">
              <TextLink href={t().href} title={t().label} onClick={() => props.ctx.close()}>
                {line(from()) || t().label}
              </TextLink>
            </p>
          )}
        </Show>
        <Show when={live()}>
          <Progress value={Math.round(job().progress)} label="Progress" />
          <p class="text-xs text-muted tabular-nums">
            {job().status === "cancelling"
              ? "Stopping"
              : job().waiting && (job().progress <= 0 || job().waiting === "Waiting for Storage")
                ? job().waiting
                : runState(
                    job().progress,
                    steps(),
                    timeLeft(job(), now(), typical()),
                    loading(),
                    runTime(job(), now()),
                    job().phase,
                  )}
            {job().status === "running" && slow(job(), now(), typical())
              ? " · Slower Than Usual"
              : ""}
          </p>
          <Show when={Object.keys(previews()).length > 1}>
            <div class="flex flex-wrap gap-1.5">
              {/* By place, so a new partial swaps the image's source rather than remounting it. */}
              <For each={Object.entries(previews())} keyed={false}>
                {(entry) => (
                  <img
                    src={entry()[1]}
                    alt={`Output ${Number(entry()[0]) + 1} So Far`}
                    class="size-10 rounded-sm object-cover"
                  />
                )}
              </For>
            </div>
          </Show>
        </Show>
        <Show when={shrinks() || localVideo()}>
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Show when={shrinks()}>
              <Button size="sm" variant="secondary" onClick={() => smaller.mutate(job().id)}>
                Retry Smaller
              </Button>
            </Show>
            <Show when={localVideo()}>
              <Button size="sm" variant="secondary" onClick={() => runLocally.mutate(job().id)}>
                Make With Local Video
              </Button>
            </Show>
          </div>
        </Show>
        <Show when={open()}>
          <Show when={live() && previews()[0]}>
            {(src) => <img src={src()} alt="Output So Far" class="max-h-64 rounded-md" />}
          </Show>
          <Sent job={job()} />
        </Show>
      </div>
    </div>
  );
}
