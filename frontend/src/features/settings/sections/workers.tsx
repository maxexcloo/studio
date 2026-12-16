import { RefreshCw } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { ago, count } from "../../../lib/format";
import {
  useAdminJobAction,
  useAdminJobs,
  useHoldQueue,
  useMaintenance,
  useModelAction,
  useServiceAction,
} from "../../../queries/admin";
import { useQueueState } from "../../../queries/jobs";
import { modelName, useModels, useServices } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { SwitchRow } from "../../../ui/switch";
import { KINDS, running, ServiceState } from "../../queue/health";
import { Preview } from "../form";

/** The kind of job each Radiance service that Studio pauses and stops runs, and of model each serves. */
const JOB_KINDS: Record<string, string> = { images: "image", videos: "video" };
const MODEL_KINDS: Record<string, string> = { ...JOB_KINDS, text: "chat" };

/** Workers: each Radiance service's health and load with its controls, and the queue-wide hold. */
export default function Workers() {
  const services = useServices();
  const queue = useQueueState();
  const hold = useHoldQueue();
  const jobs = useAdminJobs();
  const act = useServiceAction();
  const models = useModels();
  const model = useModelAction();
  const runningOn = (kind: string) =>
    jobs.data?.some((j) => j.status === "running" && j.provider === "radiance" && j.kind === kind);
  const inUse = (service: string) =>
    (models.data ?? []).filter(
      (m) =>
        m.capabilities.kind === MODEL_KINDS[service] &&
        (m.state === "resident" || m.state === "loading"),
    );
  // On Radiance mx.61 and later, Unload also cancels a load in progress.
  const unload = (name: string, action: "park" | "unload") => model.mutate({ name, action });
  return (
    <>
      <Group title="Queue">
        <SwitchRow
          label="Hold Queue"
          hint="Nothing new starts for anyone; running work finishes."
          checked={!!queue.data?.held}
          onChange={(on) => hold.mutate(on)}
        />
      </Group>
      <Group
        title="Services"
        hint={
          <>
            Load, park and pin Radiance's models in{" "}
            <a class="text-foreground hover:underline" href="/library/models">
              Library › Models
            </a>
            .
          </>
        }
        action={
          <Button size="sm" variant="secondary" onClick={() => void services.refetch()}>
            <Icon of={RefreshCw} />
            Refresh
          </Button>
        }
      >
        <For each={running(services.data ?? undefined)}>
          {(s) => (
            <>
              <Row
                label={KINDS[s.id] ?? s.id}
                hint={`${s.running} running · ${s.queued} queued${s.failed ? ` · ${s.failed} failed` : ""} · ${s.resident} of ${s.models} models loaded`}
              >
                <span class="text-sm text-muted">
                  <ServiceState service={s} />
                </span>
                <Show when={JOB_KINDS[s.id]}>
                  {(kind) => (
                    <>
                      <Show when={runningOn(kind())}>
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={`Stop ${KINDS[s.id]}`}
                          onClick={() => act.mutate({ service: s.id, action: "stop" })}
                        >
                          Stop
                        </Button>
                      </Show>
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={`${s.paused ? "Resume" : "Pause"} ${KINDS[s.id]}`}
                        onClick={() =>
                          act.mutate({
                            service: s.id,
                            action: s.paused ? "resume" : "pause",
                          })
                        }
                      >
                        {s.paused ? "Resume" : "Pause"}
                      </Button>
                    </>
                  )}
                </Show>
              </Row>
              <For each={inUse(s.id)}>
                {(m) => (
                  <Row
                    class="pl-4"
                    label={modelName(models.data, m.id)}
                    hint={m.state === "loading" ? "Loading" : "Loaded"}
                  >
                    <Show
                      when={m.state === "resident"}
                      fallback={
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => unload(m.id, "unload")}
                        >
                          Cancel Load
                        </Button>
                      }
                    >
                      <Button size="sm" variant="secondary" onClick={() => unload(m.id, "park")}>
                        Park
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => unload(m.id, "unload")}>
                        Unload
                      </Button>
                    </Show>
                  </Row>
                )}
              </For>
            </>
          )}
        </For>
      </Group>
    </>
  );
}

/** Unfinished Items: every account's queued, running and failed work, with Stop, Retry and Clear. */
export function Unfinished() {
  const jobs = useAdminJobs();
  const act = useAdminJobAction();
  const maintenance = useMaintenance();
  const models = useModels();
  const [status, setStatus] = createSignal<"waiting" | "failed">("waiting");
  const shown = () =>
    (jobs.data ?? []).filter((j) => (status() === "failed") === (j.status === "failed"));
  const ids = () => shown().map((j) => j.id);
  return (
    <Group
      title={status() === "failed" ? "Failed" : "Running and Queued"}
      hint={
        maintenance.data &&
        `${count(maintenance.data.unfinished, "item")} waiting or running for everyone`
      }
      action={
        <div class="flex items-center gap-2">
          <Show when={shown().length > 1}>
            <Show
              when={status() === "failed"}
              fallback={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => act.mutate({ action: "stop", ids: ids() })}
                >
                  Stop All
                </Button>
              }
            >
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act.mutate({ action: "retry", ids: ids() })}
              >
                Retry All
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act.mutate({ action: "clear", ids: ids() })}
              >
                Clear All
              </Button>
            </Show>
          </Show>
          <Segmented
            label="Show"
            value={status()}
            onChange={setStatus}
            options={[
              { value: "waiting", label: "Waiting" },
              { value: "failed", label: "Failed" },
            ]}
          />
        </div>
      }
    >
      <Preview items={shown()} limit={6} fallback={<Empty>Nothing here.</Empty>}>
        {(j) => (
          <div class="flex min-h-row items-center gap-3 py-2">
            <div class="min-w-0 flex-1">
              <p class="truncate text-base md:text-sm">{j.title}</p>
              <p class="truncate text-xs text-muted">
                {j.account} · {modelName(models.data, j.model)} ·{" "}
                {j.status === "running" ? "Running" : j.status === "queued" ? "Queued" : j.error} ·{" "}
                {ago(j.createdAt)}
              </p>
            </div>
            <Show
              when={j.status === "failed"}
              fallback={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => act.mutate({ action: "stop", ids: [j.id] })}
                >
                  Stop
                </Button>
              }
            >
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act.mutate({ action: "retry", ids: [j.id] })}
              >
                Retry
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act.mutate({ action: "clear", ids: [j.id] })}
              >
                Clear
              </Button>
            </Show>
          </div>
        )}
      </Preview>
    </Group>
  );
}
