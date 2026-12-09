import { useNavigate } from "@solidjs/router";
import { RefreshCw } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { ago } from "../../../lib/format";
import { useQueueState } from "../../../queries/jobs";
import { modelName, useModels, useServices } from "../../../queries/models";
import { useAdminJobAction, useAdminJobs, useHoldQueue } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Icon } from "../../../ui/icon";
import { Segmented } from "../../../ui/segmented";
import { SwitchRow } from "../../../ui/switch";
import { Group, Preview, Row } from "../form";

const NAMES: Record<string, string> = {
  cloud: "Cloud",
  image: "Images",
  text: "Text",
  video: "Videos",
};

/** Workers: each Radiance service's health and load, and the queue-wide hold. */
export default function Workers() {
  const services = useServices();
  const queue = useQueueState();
  const hold = useHoldQueue();
  const navigate = useNavigate();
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
        action={
          <Button size="sm" variant="tertiary" onClick={() => void services.refetch()}>
            <Icon of={RefreshCw} class="size-4" />
            Refresh
          </Button>
        }
      >
        <For each={services.data}>
          {(s) => (
            <Row
              label={
                <span class="flex items-center gap-2">
                  {NAMES[s.id] ?? s.id}
                  <Show when={s.state !== "idle" && s.state !== "busy"}>
                    <span class="chip chip--sm chip--warning">{s.state}</span>
                  </Show>
                </span>
              }
              hint={`${s.running} running · ${s.queued} queued${s.failed ? ` · ${s.failed} failed` : ""} · ${s.resident} of ${s.models} models loaded`}
            >
              <span class="text-sm text-muted">{s.state === "busy" ? "Busy" : "Idle"}</span>
            </Row>
          )}
        </For>
      </Group>
      <Group title="Models">
        <Row label="Load, park and pin Radiance's models" hint="In Library › Models.">
          <Button size="sm" variant="secondary" onClick={() => navigate("/library/models")}>
            Open Models
          </Button>
        </Row>
      </Group>
    </>
  );
}

/** Unfinished Items: every account's queued, running and failed work, with Stop, Retry and Clear. */
export function Unfinished() {
  const jobs = useAdminJobs();
  const act = useAdminJobAction();
  const models = useModels();
  const [status, setStatus] = createSignal<"waiting" | "failed">("waiting");
  const shown = () =>
    (jobs.data ?? []).filter((j) => (status() === "failed") === (j.status === "failed"));
  const ids = () => shown().map((j) => j.id);
  return (
    <Group
      title={status() === "failed" ? "Failed" : "Running and Queued"}
      action={
        <Segmented
          label="Show"
          value={status()}
          onChange={setStatus}
          options={[
            { value: "waiting", label: "Waiting" },
            { value: "failed", label: "Failed" },
          ]}
        />
      }
    >
      <Preview
        items={shown()}
        limit={6}
        fallback={<p class="py-4 text-sm text-muted">Nothing here.</p>}
      >
        {(j) => (
          <div class="flex min-h-14 items-center gap-3 py-2">
            <div class="min-w-0 flex-1">
              <p class="truncate text-base md:text-sm">{j.prompt}</p>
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
                variant="ghost"
                onClick={() => act.mutate({ action: "clear", ids: [j.id] })}
              >
                Clear
              </Button>
            </Show>
          </div>
        )}
      </Preview>
      <Show when={shown().length > 1}>
        <div class="flex justify-end gap-2 py-3">
          <Show
            when={status() === "failed"}
            fallback={
              <Button
                size="sm"
                variant="danger"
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
              variant="ghost"
              onClick={() => act.mutate({ action: "clear", ids: ids() })}
            >
              Clear All
            </Button>
          </Show>
        </div>
      </Show>
    </Group>
  );
}
