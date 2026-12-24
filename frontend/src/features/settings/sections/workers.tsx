import { useNavigate } from "@solidjs/router";
import { RefreshCw } from "lucide";
import { createSignal, For, Show } from "solid-js";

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
import { useQueueState } from "../../../queries/jobs";
import { useModelNameOrId, useModels, useServices } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { confirmAction } from "../../../ui/dialogs";
import { Group, GroupHeader, Preview, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Row } from "../../../ui/row";
import { ShowMenu } from "../../../ui/show-menu";
import { SwitchRow } from "../../../ui/switch";
import { Toolbar } from "../../../ui/toolbar";
import { KINDS, running, ServiceState } from "../../activity/health";
import { gib } from "./measures";
import { Placed } from "./plugins";

/** The kind of job each Radiance service that Studio pauses and stops runs, and of model each serves. */
const JOB_KINDS: Record<string, string> = { images: "image", videos: "video" };
const MODEL_KINDS: Record<string, string> = { ...JOB_KINDS, text: "chat" };

type Status = "waiting" | "failed";

/** Workers: everyone's unfinished work under its switch, then A–Z the queue-wide hold, Radiance, each Radiance service's health and load with its controls, and studio-agent. */
export default function Workers() {
  const navigate = useNavigate();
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
  const [status, setStatus] = createSignal<Status>("waiting");
  return (
    <>
      <Toolbar
        noun="Workers"
        start={
          <>
            {/* The page's title leads the row on a wide screen; a phone's header names it. */}
            <h2 class="mr-2 hidden text-lg font-medium md:block">Workers</h2>
            <ShowMenu
              value={status()}
              options={[
                { value: "waiting", label: "Running & Waiting" },
                { value: "failed", label: "Failed & Stopped" },
              ]}
              onChange={(v) => setStatus(v as Status)}
            />
          </>
        }
        tools={
          <Button
            variant="ghost"
            label="Refresh"
            onClick={() => {
              void jobs.refetch();
              void services.refetch();
              void cards.refetch();
            }}
          >
            <Icon of={RefreshCw} />
          </Button>
        }
      />
      <Unfinished status={status()} />
      <Placed
        section="workers"
        own={{
          Generations: () => (
            <Group title="Generations">
              <SwitchRow
                label="Hold Generations"
                hint="Nothing new starts for anyone while running work finishes."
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
          ),
          Services: () => (
            <Group
              title="Services"
              hint={
                <>
                  Load, park and pin Radiance's models in{" "}
                  <a
                    class="text-foreground hover:underline"
                    href="/administration/models"
                    onClick={(e) => {
                      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      navigate("/administration/models");
                    }}
                  >
                    Administration › Models
                  </a>
                  .
                </>
              }
            >
              <For each={running(services.data ?? undefined)} keyed={(s) => s.id}>
                {(s) => (
                  <>
                    <Row
                      label={KINDS[s().id] ?? s().id}
                      hint={[
                        s().running && `${s().running} running`,
                        s().queued && `${s().queued} waiting`,
                        s().failed && `${s().failed} failed`,
                        s().models && `${s().resident} of ${count(s().models, "model")} loaded`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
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
                <Row label="GPU Memory">
                  <div class="flex flex-col items-end text-sm text-muted tabular-nums">
                    <For each={cards.data!} keyed={(c) => c.card}>
                      {(c) => (
                        <span>
                          {cards.data!.length > 1 && `Card ${c().card} · `}
                          {gib(c().freeBytes / 2 ** 30)} Free
                        </span>
                      )}
                    </For>
                  </div>
                </Row>
              </Show>
            </Group>
          ),
        }}
      />
    </>
  );
}

/** Each person's queued and running work, then failed and cancelled, with Stop, Retry and Clear. */
function Unfinished(props: { status: Status }) {
  const status = () => props.status;
  const jobs = useAdminJobs();
  const act = useAdminJobAction();
  const modelName = useModelNameOrId();
  // Failed and cancelled work has ended: it waits for Retry or Clear, never for Stop.
  const ended = (j: StoreAccountJob) => j.status === "failed" || j.status === "cancelled";
  const shown = () => (jobs.data ?? []).filter((j) => (status() === "failed") === ended(j));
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
  return (
    <Group
      title="Jobs"
      note={shown().length || undefined}
      action={
        shown().length > 1 && (
          <Show when={status() === "failed"} fallback={stopAll()}>
            {button("Retry All", "retry", ids())}
            {button("Clear All", "clear", ids())}
          </Show>
        )
      }
      empty={
        !shown().length &&
        (status() === "failed" ? "Nothing Failed or Stopped" : "Nothing Running or Waiting")
      }
    >
      <For each={people()} keyed={([account]) => account}>
        {(entry) => (
          <div class="divide-y divide-separator">
            <GroupHeader sub title={entry()[0]} note={count(entry()[1].length, "job")} />
            <Preview items={entry()[1]} limit={6}>
              {(j) => (
                <RecordRow
                  name={j.title ?? ""}
                  oneLine
                  wrapMeta={!!j.detail}
                  meta={[
                    modelName(j.model),
                    j.status === "running"
                      ? "Running"
                      : j.status === "queued"
                        ? "Waiting"
                        : j.status === "cancelled"
                          ? "Stopped"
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
          </div>
        )}
      </For>
    </Group>
  );
}
