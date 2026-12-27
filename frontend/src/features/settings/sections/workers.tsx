import { For, Show } from "solid-js";

import type { StoreAccountJob } from "../../../api/types.gen";
import { ago, count, timeLabel } from "../../../lib/format";
import { byName, collate } from "../../../lib/sort";
import {
  useAdminJobAction,
  useAdminJobs,
  useCards,
  useHoldQueue,
  useModelAction,
  usePausedModels,
  useResumeModel,
  useServiceAction,
} from "../../../queries/admin";
import { awaiting } from "../../../queries/client";
import { useQueueState } from "../../../queries/jobs";
import { useModelNameOrId, useModels, useServices } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { confirmAction } from "../../../ui/dialogs";
import { LoadingState } from "../../../ui/empty";
import { Group, Preview, RecordRow } from "../../../ui/group";
import { Meter } from "../../../ui/progress";
import { Row } from "../../../ui/row";
import { Stats } from "../../../ui/stat-table";
import { SwitchRow } from "../../../ui/switch";
import { Toolbar } from "../../../ui/toolbar";
import { KINDS, running, ServiceState } from "../../activity/health";
import { gib } from "./measures";

/** The kind of job each Radiance service that Studio pauses and stops runs, and of model each serves. */
const JOB_KINDS: Record<string, string> = { images: "image", videos: "video" };
const MODEL_KINDS: Record<string, string> = { ...JOB_KINDS, text: "chat" };

type Status = "running" | "waiting" | "failed";

/** Workers: everyone's unfinished work under its switch, then A–Z the queue-wide hold, Radiance, each Radiance service's health and load with its controls. */
export default function Workers() {
  const services = useServices();
  const cards = useCards();
  const queue = useQueueState();
  const hold = useHoldQueue();
  const jobs = useAdminJobs();
  const act = useServiceAction();
  const models = useModels(),
    modelName = useModelNameOrId();
  const model = useModelAction();
  const paused = usePausedModels();
  const resume = useResumeModel();
  const runningOn = (kind: string) =>
    jobs.data?.some((j) => j.status === "running" && j.provider === "radiance" && j.kind === kind);
  const inUse = (service: string) =>
    (models.data ?? [])
      .filter(
        (m) =>
          m.capabilities.kind === MODEL_KINDS[service] &&
          (m.state === "resident" || m.state === "loading"),
      )
      .toSorted(byName);
  // On Radiance mx.61 and later, Unload also cancels a load in progress.
  const unload = (name: string, action: "park" | "unload") => model.mutate({ name, action });
  return (
    <>
      <Toolbar
        noun="Workers"
        start={
          // The page's title leads the row on a wide screen; a phone's header names it.
          <h2 class="hidden text-lg font-medium md:block">Workers</h2>
        }
      />
      <Show
        when={!awaiting(jobs, queue, paused, services, cards, models)}
        fallback={<LoadingState label="Loading Workers" />}
      >
        <Unfinished status="running" />
        <Unfinished status="waiting" />
        <Unfinished status="failed" />
        <Group title="Generations">
          <SwitchRow
            label="Hold Generations"
            hint="Running work finishes; nothing new starts."
            checked={!!queue.data?.held}
            onChange={(on) => hold.mutate(on)}
          />
          <For each={paused.data} keyed={(m) => m.model}>
            {(m) => (
              <Row
                label={modelName(m().model)}
                hint={`Paused after ${m().failures} failures in a row until ${timeLabel(m().until)}.`}
              >
                <Button size="sm" variant="secondary" onClick={() => resume.mutate(m().model)}>
                  Resume
                </Button>
              </Row>
            )}
          </For>
        </Group>
        <Group title="Services">
          <For each={running(services.data ?? undefined)} keyed={(s) => s.id}>
            {(s) => (
              <>
                <Row
                  label={KINDS[s().id] ?? s().id}
                  hint={
                    <Stats
                      layout="inline"
                      stats={[
                        ["Running", s().running ? String(s().running) : undefined],
                        ["Waiting", s().queued ? String(s().queued) : undefined],
                        ["Failed", s().failed ? String(s().failed) : undefined],
                        [
                          "Models Loaded",
                          s().models ? `${s().resident} of ${s().models}` : undefined,
                        ],
                      ]}
                    />
                  }
                >
                  <span class="text-sm text-muted">
                    <ServiceState service={s()} />
                  </span>
                  <Show when={JOB_KINDS[s().id]}>
                    {(kind) => (
                      <>
                        <Show when={runningOn(kind()) && s().resident > 0}>
                          <Button
                            size="sm"
                            variant="secondary"
                            aria-label={`Stop ${KINDS[s().id]}`}
                            title="Stops every job running on this service."
                            onClick={() =>
                              act.mutate({
                                service: s().id,
                                action: "stop",
                              })
                            }
                          >
                            Stop
                          </Button>
                        </Show>
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={`${s().paused ? "Resume" : "Pause"} ${KINDS[s().id]}`}
                          title={
                            s().paused
                              ? "Starts the waiting jobs again, in order."
                              : "Holds new jobs back while running ones finish."
                          }
                          onClick={() =>
                            act.mutate({
                              service: s().id,
                              action: s().paused ? "resume" : "pause",
                            })
                          }
                        >
                          {s().paused ? "Resume" : "Pause"}
                        </Button>
                      </>
                    )}
                  </Show>
                </Row>
                <For each={inUse(s().id)} keyed={(m) => m.id}>
                  {(m) => (
                    <Row
                      class="pl-4"
                      label={modelName(m().id)}
                      hint={m().state === "loading" ? "Loading" : "Loaded"}
                    >
                      <Show
                        when={m().state === "resident"}
                        fallback={
                          <Button
                            size="sm"
                            variant="secondary"
                            title="Stops loading this model."
                            onClick={() => unload(m().id, "unload")}
                          >
                            Stop Loading
                          </Button>
                        }
                      >
                        <Button
                          size="sm"
                          variant="secondary"
                          title="Frees its GPU memory but keeps it ready to return quickly."
                          onClick={() => unload(m().id, "park")}
                        >
                          Park
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          title="Frees all its memory; its next run loads it again."
                          onClick={() => unload(m().id, "unload")}
                        >
                          Unload
                        </Button>
                      </Show>
                    </Row>
                  )}
                </For>
              </>
            )}
          </For>
          <Show when={cards.data?.length}>
            <Row
              label="GPU Memory"
              hint={
                (cards.data?.[0]?.waiting ?? 0) > 0
                  ? `${count(cards.data![0]!.waiting!, "request")} waiting for memory.`
                  : undefined
              }
            >
              <div class="flex flex-col items-end gap-2 text-sm text-muted tabular-nums">
                <For each={cards.data!} keyed={(c) => c.card}>
                  {(c) => {
                    const total = () => c().totalBytes ?? 0;
                    const used = () => Math.max(0, total() - c().freeBytes);
                    const pct = () => (total() > 0 ? Math.round((used() / total()) * 100) : 0);
                    const waiting = () => c().waiting ?? 0;
                    const tone = () => {
                      if (total() > 0 && pct() >= 95) return "danger" as const;
                      if (c().freeBytes <= 0 && waiting() > 0) return "danger" as const;
                      if ((total() > 0 && pct() >= 85) || waiting() > 0) return "warning" as const;
                      return "default" as const;
                    };
                    const cue = () => {
                      if (c().freeBytes <= 0 && waiting() > 0) return "Stalled";
                      if (total() > 0 && pct() >= 95) return "Full";
                      if (total() > 0 && pct() >= 85) return "Tight";
                      return "";
                    };
                    const cardName = () =>
                      cards.data!.length > 1 ? `Card ${c().card}` : "GPU Memory";
                    return (
                      <Show
                        when={total() > 0}
                        fallback={
                          <span>
                            {cards.data!.length > 1 && `Card ${c().card} · `}
                            {gib(c().freeBytes / 2 ** 30)} Free
                            <Show when={cue()}>
                              {(label) => (
                                <span
                                  class={tone() === "danger" ? " text-danger" : " text-warning"}
                                >
                                  {" "}
                                  · {label()}
                                </span>
                              )}
                            </Show>
                          </span>
                        }
                      >
                        <div class="flex flex-col items-end gap-1">
                          <span>
                            {cards.data!.length > 1 && `Card ${c().card} · `}
                            {gib(used() / 2 ** 30)} of {gib(total() / 2 ** 30)}
                            <Show when={cue()}>
                              {(label) => (
                                <span
                                  class={tone() === "danger" ? " text-danger" : " text-warning"}
                                >
                                  {" "}
                                  · {label()}
                                </span>
                              )}
                            </Show>
                          </span>
                          <Meter
                            label={`${cardName()} Used`}
                            value={used()}
                            max={total()}
                            tone={tone()}
                            class="w-40 max-w-full"
                          />
                        </div>
                      </Show>
                    );
                  }}
                </For>
              </div>
            </Row>
          </Show>
        </Group>
      </Show>
    </>
  );
}

/** Each person's running or waiting work with Stop, or, while there is any, the failed and cancelled with Retry and Clear. */
function Unfinished(props: { status: Status }) {
  const status = () => props.status;
  const jobs = useAdminJobs();
  const act = useAdminJobAction();
  const modelName = useModelNameOrId();
  // Failed and cancelled work has ended: it waits for Retry or Clear, never for Stop.
  const ended = (j: StoreAccountJob) => j.status === "failed" || j.status === "cancelled";
  const shown = () =>
    (jobs.data ?? []).filter((j) =>
      status() === "failed"
        ? ended(j)
        : status() === "waiting"
          ? j.status === "queued"
          : !ended(j) && j.status !== "queued",
    );
  const people = () => {
    const by = new Map<string, StoreAccountJob[]>();
    for (const j of shown()) by.set(j.account, [...(by.get(j.account) ?? []), j]);
    return [...by].sort(([a], [b]) => collate(a, b));
  };
  const TIPS = {
    clear: "Removes it from this list.",
    retry: "Runs it again.",
    stop: "Stops it; a result already saving is kept.",
  };
  const button = (label: string, action: "stop" | "retry" | "clear", ids: number[]) => (
    <Button
      size="sm"
      variant="secondary"
      title={TIPS[action]}
      onClick={() => act.mutate({ action, ids })}
    >
      {label}
    </Button>
  );
  const ids = () => shown().map((j) => j.id);
  const accounts = () => people().map(([a]) => a);
  // Stopping everything shown confirms, as Activity's Stop All does.
  const stopAll = () => (
    <Button
      size="sm"
      variant="secondary"
      title="Stops every waiting and running job listed."
      onClick={() =>
        confirmAction({
          title: "Stop All Generations",
          action: "Stop All",
          body: `Stops ${count(ids().length, "waiting or running generation")}${accounts().length > 1 ? " for every account" : ` for ${accounts()[0]}`}. Results already saving are kept.`,
          danger: true,
          run: () => act.mutate({ action: "stop", ids: ids() }),
        })
      }
    >
      Stop All
    </Button>
  );
  const flat = () => people().flatMap(([account, jobs]) => jobs.map((j) => ({ account, job: j })));
  return (
    <Show when={status() === "running" || shown().length}>
      <Group
        collapsible
        title={
          status() === "failed"
            ? "Failed & Stopped"
            : status() === "waiting"
              ? "Waiting"
              : "Running"
        }
        note={shown().length || undefined}
        action={
          shown().length > 1 && (
            <Show when={status() === "failed"} fallback={stopAll()}>
              {button("Retry All", "retry", ids())}
              {button("Clear All", "clear", ids())}
            </Show>
          )
        }
        empty={!shown().length && "Nothing Running"}
      >
        <Preview items={flat()}>
          {({ account, job: j }) => (
            <RecordRow
              name={j.title ?? ""}
              oneLine
              wrapMeta={!!j.detail}
              meta={[
                people().length > 1 && account,
                modelName(j.model),
                j.status === "running"
                  ? "Running"
                  : j.status === "queued"
                    ? "Waiting"
                    : j.status === "cancelled"
                      ? "Stopped"
                      : j.detail &&
                          j.error &&
                          j.detail.toLowerCase().includes(j.error.toLowerCase())
                        ? undefined
                        : j.error,
                ago(j.createdAt),
                j.detail,
              ]
                .filter(Boolean)
                .join(" · ")}
              trailing={
                <Show when={ended(j)} fallback={button("Stop", "stop", [j.id])}>
                  {button("Retry", "retry", [j.id])}
                  {button("Clear", "clear", [j.id])}
                </Show>
              }
            />
          )}
        </Preview>
      </Group>
    </Show>
  );
}
