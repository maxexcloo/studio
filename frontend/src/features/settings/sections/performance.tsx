import { X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreBenchmark, StoreSuite } from "../../../api/types.gen";
import { count, dateTime } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import {
  useBenchmarks,
  useDeleteBenchmark,
  usePerformance,
  useRunBenchmark,
  useStopBenchmark,
} from "../../../queries/admin";
import { modelName, useModels } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { Chip } from "../../../ui/chips";
import { Confirm } from "../../../ui/confirm";
import { chooseMany } from "../../../ui/dialogs";
import { Empty } from "../../../ui/empty";
import { Group, Preview, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { byFamily } from "../../../ui/menu-items";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { SwitchRow } from "../../../ui/switch";
import {
  averages,
  benchmarkResult,
  benchmarkRun,
  benchmarkScore,
  fleetTimes,
  traffic,
} from "./measures";

const KINDS: Record<string, string> = {
  audio: "Audio",
  chat: "Chat",
  embed: "Embedding",
  image: "Image",
  mask: "Mask",
  upscale: "Upscale",
  video: "Video",
};
const SUITES: Record<StoreSuite, string> = {
  betterbench: "BetterBench",
  media: "Smoke Test",
  mediabench: "MediaBench",
  qualitybench: "QualityBench",
};

/** A model's name with its flag and total, and its figures under them. */
const Measured = (props: { name: string; flag?: string; total?: string; figures: string }) => (
  <div class="space-y-1 py-3">
    <div class="flex items-center justify-between gap-3 text-sm">
      <span class="flex min-w-0 items-center gap-2">
        <span class="truncate">{props.name}</span>
        <Show when={props.flag}>{(flag) => <Chip size="sm">{flag()}</Chip>}</Show>
      </span>
      <span class="shrink-0 text-muted tabular-nums">{props.total}</span>
    </div>
    <p class="text-xs text-muted tabular-nums">{props.figures}</p>
  </div>
);

/** Performance: how fast each model runs here, Radiance's own timings, the cloud gateway's and benchmarks. */
export default function Performance() {
  const [days, setDays] = createSignal("30");
  const performance = usePerformance(() => Number(days()));
  const models = useModels();
  const name = (id: string) => modelName(models.data, id);
  const fleet = () => (performance.data?.fleet ?? []).filter((f) => fleetTimes(f));
  return (
    <>
      <Group
        title="Averages"
        hint="Generation times include any wait at Radiance or the cloud. Samples are kept for 30 days."
        action={
          <Segmented
            label="Period"
            value={days()}
            onChange={setDays}
            options={[
              {
                value: "7",
                label: <span class="whitespace-nowrap">7 Days</span>,
              },
              {
                value: "30",
                label: <span class="whitespace-nowrap">30 Days</span>,
              },
            ]}
          />
        }
      >
        <For
          each={sortedBy(performance.data?.models, (m) => name(m.model))}
          keyed={(m) => `${m.provider} ${m.kind} ${m.model}`}
          fallback={<Empty>No runs in this period.</Empty>}
        >
          {(m) => (
            <Measured
              name={name(m().model)}
              flag={KINDS[m().kind] ?? m().kind}
              total={count(m().samples, "run")}
              figures={averages(m())}
            />
          )}
        </For>
      </Group>
      <Show when={fleet().length}>
        <Group title="Radiance Now" hint="Each model's last load, park and restore.">
          <For each={sortedBy(fleet(), (f) => name(f.model))} keyed={(f) => f.model}>
            {(f) => <Measured name={name(f().model)} figures={fleetTimes(f())} />}
          </For>
        </Group>
      </Show>
      <Show when={performance.data?.gateway}>
        {(gateway) => (
          <Group title="Cloud Gateway" hint="Every client's requests since the gateway started.">
            <For
              each={sortedBy(gateway().models, (t) => name(t.model))}
              keyed={(t) => t.model}
              fallback={
                <Empty>
                  {gateway().available ? "No requests yet." : "Gateway metrics are unavailable."}
                </Empty>
              }
            >
              {(t) => (
                <Measured
                  name={name(t().model)}
                  total={count(t().requests, "request")}
                  figures={traffic(t())}
                />
              )}
            </For>
          </Group>
        )}
      </Show>
      <Benchmarks />
    </>
  );
}

function Benchmarks() {
  const benchmarks = useBenchmarks();
  const remove = useDeleteBenchmark();
  const models = useModels();
  const [deleting, setDeleting] = createSignal<StoreBenchmark>();
  const of = (suite: StoreSuite) =>
    (benchmarks.data?.results ?? []).filter((b) => b.suite === suite);
  const shown = () =>
    (["betterbench", "mediabench", "qualitybench"] as const).filter(
      (suite) => of(suite).length || benchmarks.data?.runner.installed?.includes(suite),
    );
  return (
    <>
      <RunBenchmark />
      <For each={shown()}>
        {(suite) => (
          <Group title={SUITES[suite]}>
            <For
              each={of(suite)}
              keyed={(b) => b.id}
              fallback={<Empty>No {SUITES[suite]} results yet.</Empty>}
            >
              {(b) => (
                <div class="flex items-start gap-2">
                  <div class="min-w-0 flex-1">
                    <Measured
                      name={modelName(models.data, b().model)}
                      flag={
                        b().reasoning
                          ? `Reasoning ${b().reasoning === "on" ? "On" : "Off"}`
                          : b().setup
                      }
                      total={benchmarkScore(b())}
                      figures={benchmarkResult(b())}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    class="mt-1.5"
                    label="Delete Result"
                    disabled={remove.isPending}
                    onClick={() => setDeleting(b())}
                  >
                    <Icon of={X} />
                  </Button>
                </div>
              )}
            </For>
          </Group>
        )}
      </For>
      <Confirm
        open={!!deleting()}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title="Delete Benchmark Result"
        action="Delete"
        danger
        onConfirm={() => remove.mutate(deleting()!.id)}
      >
        <p>The result and its details are removed.</p>
      </Confirm>
    </>
  );
}

const STATUSES: Record<string, string> = {
  failed: "Failed",
  queued: "Waiting",
  running: "Running",
  stopped: "Stopped",
};

/**
 * Runs a benchmark installed beside Studio on Radiance's chat models, or Studio's own media test on
 * its image and video models: several models run in turn, each a row with who asked and how it went.
 */
function RunBenchmark() {
  const benchmarks = useBenchmarks();
  const run = useRunBenchmark();
  const stop = useStopBenchmark();
  const models = useModels();
  const [quick, setQuick] = createSignal(true);
  const runner = () => benchmarks.data?.runner;
  const installed = () => runner()?.installed ?? [];
  const runs = () => runner()?.runs ?? [];
  const choose = (suite: StoreSuite) =>
    chooseMany({
      title: "Choose Models",
      action: "Run",
      options: byFamily(
        (models.data ?? [])
          .filter(
            (m) =>
              !m.id.startsWith("cloud/") &&
              (suite === "media"
                ? m.capabilities.kind === "image" || m.capabilities.kind === "video"
                : m.capabilities.kind === "chat"),
          )
          .map((m) => ({ ...m, family: m.familyName ?? "Other" })),
        (m) => ({
          label: m.name,
          run: () => run.mutate({ model: m.id, quick: quick(), suite }),
        }),
      ),
    });
  return (
    <Show when={installed().length}>
      <Group title="Run Benchmark">
        <Show when={installed().some((suite) => suite !== "media")}>
          <SwitchRow
            label="Quick"
            hint="Runs fewer tests; a full run can take hours."
            checked={quick()}
            onChange={setQuick}
          />
        </Show>
        <Row label="Benchmark" hint="Tests the models picked, one after another." stack>
          <For each={installed()}>
            {(suite) => (
              <Button size="sm" variant="secondary" onClick={() => choose(suite)}>
                Run {SUITES[suite]}
              </Button>
            )}
          </For>
        </Row>
        <Preview
          items={runs()}
          action={
            <Show when={runs().some((r) => r.status === "queued" || r.status === "running")}>
              <Button
                size="sm"
                variant="secondary"
                title="Stops the benchmark runs still waiting or running."
                disabled={stop.isPending}
                onClick={() => stop.mutate()}
              >
                Stop
              </Button>
            </Show>
          }
        >
          {(r) => (
            <RecordRow
              name={modelName(models.data, r.model)}
              flags={[SUITES[r.suite], STATUSES[r.status]]}
              meta={[r.requester, r.error || benchmarkRun(r), dateTime(r.at)]
                .filter(Boolean)
                .join(" · ")}
              wrapMeta
            />
          )}
        </Preview>
      </Group>
    </Show>
  );
}
