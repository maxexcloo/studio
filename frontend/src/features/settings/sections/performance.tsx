import { X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreBenchmark, StoreSuite } from "../../../api/types.gen";
import { count } from "../../../lib/format";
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
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { byFamily } from "../../../ui/menu-items";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { Select } from "../../../ui/select";
import { SwitchRow } from "../../../ui/switch";
import { averages, benchmarkResult, benchmarkScore, fleetTimes, traffic } from "./measures";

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

/** Runs a benchmark installed beside Studio on one of Radiance's chat models, one at a time. */
function RunBenchmark() {
  const benchmarks = useBenchmarks();
  const run = useRunBenchmark();
  const stop = useStopBenchmark();
  const models = useModels();
  const chat = () =>
    sortedBy(
      (models.data ?? []).filter(
        (m) => m.capabilities.kind === "chat" && !m.id.startsWith("cloud/"),
      ),
      (m) => m.name,
    );
  const [picked, setPicked] = createSignal("");
  const [quick, setQuick] = createSignal(true);
  const model = () => picked() || chat()[0]?.id || "";
  const runner = () => benchmarks.data?.runner;
  return (
    <Show when={runner()?.installed?.length}>
      <Group
        title="Run Benchmark"
        hint={runner()?.error && `The last run failed: ${runner()!.error}`}
      >
        <Show
          when={runner()?.running}
          fallback={
            <>
              <Row label="Model" stack>
                <Select
                  label="Model"
                  value={model()}
                  options={byFamily(
                    chat().map((m) => ({ ...m, family: m.familyName ?? "Other" })),
                    (m) => ({ value: m.id, label: m.name }),
                  )}
                  onChange={setPicked}
                />
              </Row>
              <SwitchRow
                label="Quick"
                hint="Runs fewer tests; a full run can take hours."
                checked={quick()}
                onChange={setQuick}
              />
              <Row label="Benchmark" stack>
                <For each={runner()?.installed ?? []}>
                  {(suite) => (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!model() || run.isPending}
                      onClick={() => run.mutate({ model: model(), quick: quick(), suite })}
                    >
                      Run {SUITES[suite]}
                    </Button>
                  )}
                </For>
              </Row>
            </>
          }
        >
          {(running) => (
            <Row
              label={`Running ${SUITES[running().suite]}`}
              hint={modelName(models.data, running().model)}
            >
              <Button
                size="sm"
                variant="secondary"
                disabled={stop.isPending}
                onClick={() => stop.mutate()}
              >
                Stop
              </Button>
            </Row>
          )}
        </Show>
      </Group>
    </Show>
  );
}
