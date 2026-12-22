import { useNavigate } from "@solidjs/router";
import { RefreshCw } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreAccountJob } from "../../../api/types.gen";
import { ago, count, timeLabel } from "../../../lib/format";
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
import { modelName, useModels, useServices } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { confirmAction } from "../../../ui/dialogs";
import { Group, PageControls, Preview } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { SwitchRow } from "../../../ui/switch";
import { KINDS, running, ServiceState } from "../../activity/health";
import { Placed } from "./configuration";
import { gib } from "./measures";

/** The kind of job each Radiance service that Studio pauses and stops runs, and of model each serves. */
const JOB_KINDS: Record<string, string> = { images: "image", videos: "video" };
const MODEL_KINDS: Record<string, string> = { ...JOB_KINDS, text: "chat" };

type Status = "waiting" | "failed";

/** Workers: everyone's unfinished work under its switch, the queue-wide hold, each Radiance service's health and load with its controls, then Radiance, studio-agent and generation settings. */
export default function Workers() {
  const navigate = useNavigate();
  const services = useServices();
  const cards = useCards();
  const queue = useQueueState();
  const hold = useHoldQueue();
  const jobs = useAdminJobs();
  const act = useServiceAction();
  const models = useModels();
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
      .toSorted((a, b) => modelName(models.data, a.id).localeCompare(modelName(models.data, b.id)));
  // On Radiance mx.61 and later, Unload also cancels a load in progress.
  const unload = (name: string, action: "park" | "unload") => model.mutate({ name, action });
  const [status, setStatus] = createSignal<Status>("waiting");
  return (
    <>
      <PageControls
        end={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void jobs.refetch();
              void services.refetch();
              void cards.refetch();
            }}
          >
            <Icon of={RefreshCw} />
            Refresh
          </Button>
        }
      >
        <Segmented
          label="Show"
          value={status()}
          onChange={setStatus}
          options={[
            { value: "waiting", label: "Waiting" },
            { value: "failed", label: "Failed & Cancelled" },
          ]}
        />
      </PageControls>
      <Unfinished status={status()} />
      <Group title="Generations">
        <SwitchRow
          label="Hold Generations"
          hint="Nothing new starts for anyone. Running work finishes."
          checked={!!queue.data?.held}
          onChange={(on) => hold.mutate(on)}
        />
        <For each={paused.data} keyed={(m) => m.model}>
          {(m) => (
            <Row
              label={modelName(models.data, m().model)}
              hint={`Paused after ${m().failures} failures in a row until ${timeLabel(m().until)}`}
            >
              <Button size="sm" variant="secondary" onClick={() => resume.mutate(m().model)}>
                Resume
              </Button>
            </Row>
          )}
        </For>
      </Group>
      <Group
        title="Services"
        hint={
          <>
            Load, park and pin Radiance's models in{" "}
            <a
              class="text-foreground hover:underline"
              href="/library/models"
              onClick={(e) => {
                if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                navigate("/library/models");
              }}
            >
              Library › Models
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
                  s().models && `${s().resident} of ${s().models} models loaded`,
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
                          onClick={() => act.mutate({ service: s().id, action: "stop" })}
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
                    label={modelName(models.data, m().id)}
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
                          Cancel Load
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
          <Row label="GPU Memory" stack>
            <span class="text-sm text-muted tabular-nums">
              {cards
                .data!.map(
                  (c) =>
                    `${cards.data!.length > 1 ? `Card ${c.card} ` : ""}${gib(c.freeBytes / 2 ** 30)} Free`,
                )
                .join(" · ")}
            </span>
          </Row>
        </Show>
      </Group>
      <Placed section="workers" titled />
    </>
  );
}

/** Each person's queued and running work, then failed and cancelled, with Stop, Retry and Clear. */
function Unfinished(props: { status: Status }) {
  const status = () => props.status;
  const jobs = useAdminJobs();
  const act = useAdminJobAction();
  const models = useModels();
  // Failed and cancelled work has ended: it waits for Retry or Clear, never for Stop.
  const ended = (j: StoreAccountJob) => j.status === "failed" || j.status === "cancelled";
  const shown = () => (jobs.data ?? []).filter((j) => (status() === "failed") === ended(j));
  const people = () => {
    const by = new Map<string, StoreAccountJob[]>();
    for (const j of shown()) by.set(j.account, [...(by.get(j.account) ?? []), j]);
    return [...by].sort(([a], [b]) => a.localeCompare(b));
  };
  const TIPS = {
    clear: "Removes it from this list.",
    retry: "Queues it again.",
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
  // Stopping an account's work confirms, as the queue's Stop All does.
  const stopAll = (account: string, ids: number[]) => (
    <Button
      size="sm"
      variant="secondary"
      title="Stops this account's waiting and running work."
      onClick={() =>
        confirmAction({
          title: "Stop All Generations",
          action: "Stop All",
          body: `Stops ${account}'s ${count(ids.length, "waiting or running generation")}. Results already saving are kept.`,
          danger: true,
          run: () => act.mutate({ action: "stop", ids }),
        })
      }
    >
      Stop All
    </Button>
  );
  return (
    <Group
      title={status() === "failed" ? "Failed & Cancelled" : "Running & Waiting"}
      empty={
        !shown().length &&
        (status() === "failed"
          ? "Nothing failed or was cancelled."
          : "Nothing is waiting or running.")
      }
    >
      <For each={people()} keyed={([account]) => account}>
        {(entry) => {
          const account = () => entry()[0];
          const list = () => entry()[1];
          const ids = () => list().map((j) => j.id);
          return (
            <>
              <Row label={account()} hint={count(list().length, "item")}>
                <Show when={list().length > 1}>
                  <div class="flex gap-2">
                    <Show when={status() === "failed"} fallback={stopAll(account(), ids())}>
                      {button("Retry All", "retry", ids())}
                      {button("Clear All", "clear", ids())}
                    </Show>
                  </div>
                </Show>
              </Row>
              <Preview items={list()} limit={6}>
                {(j) => (
                  <div class="flex min-h-row items-center gap-3 py-2">
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-base md:text-sm">{j.title}</p>
                      <p class="truncate text-xs text-muted">
                        {modelName(models.data, j.model)} ·{" "}
                        {j.status === "running"
                          ? "Running"
                          : j.status === "queued"
                            ? "Waiting"
                            : j.status === "cancelled"
                              ? "Cancelled"
                              : j.error}{" "}
                        · {ago(j.createdAt)}
                      </p>
                      <Show when={j.detail}>
                        <p class="truncate text-xs text-muted" title={j.detail}>
                          {j.detail}
                        </p>
                      </Show>
                    </div>
                    <Show when={ended(j)} fallback={button("Stop", "stop", [j.id])}>
                      {button("Retry", "retry", [j.id])}
                      {button("Clear", "clear", [j.id])}
                    </Show>
                  </div>
                )}
              </Preview>
            </>
          );
        }}
      </For>
    </Group>
  );
}
