import { useNavigate } from "@solidjs/router";
import { Download, Gauge, Info, Timer, X } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { BenchmarkEntry, StoreBenchmark, StoreSuite } from "../../../api/types.gen";
import { sortedBy } from "../../../lib/lists/sort";
import { dateTime } from "../../../lib/values/format";
import { useBenchmarks } from "../../../queries/account/admin";
import { ready } from "../../../queries/client/client";
import { localModel, useModels } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Confirm } from "../../../ui/dialogs/confirm";
import { chooseMany } from "../../../ui/dialogs/dialogs";
import { SwitchRow } from "../../../ui/fields/switch";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { byHeading } from "../../../ui/menus/menu-items";
import { DetailSection } from "../../../ui/rows/detail-section";
import { Group, Preview, RecordRow } from "../../../ui/rows/group";
import { RecordLink, Row } from "../../../ui/rows/row";
import { type Stat, Stats, StatTable, type StatRow } from "../../../ui/rows/stat-table";
import { benchmarkResult, benchmarkRun } from "./measures";
import {
  useBenchmarkDetails,
  useDeleteBenchmark,
  useRunBenchmark,
  useStopBenchmark,
} from "./queries";
import { runOf, takes, underWay } from "./runs";

export const SUITES: Record<StoreSuite, string> = {
  betterbench: "BetterBench",
  media: "Smoke Test",
  mediabench: "MediaBench",
  qualitybench: "QualityBench",
};
/** What each benchmark tests on the models picked, which run one after another. */
const TESTS: Record<StoreSuite, string> = {
  betterbench: "Measures the speed of the text models picked.",
  media: "Runs a quick test on the image and video models picked.",
  mediabench: "Measures the speed, memory and quality of the media models picked.",
  qualitybench: "Scores the answers of the text models picked.",
};
const STATUSES: Record<string, string> = {
  failed: "Failed",
  queued: "Waiting",
  running: "Running",
  stopped: "Stopped",
};
const RESULTS = ["betterbench", "mediabench", "qualitybench"] as const;
type ResultSuite = (typeof RESULTS)[number];
const RunRow = (props: { run: BenchmarkEntry }) => (
  <RecordRow
    name={props.run.modelName ?? ""}
    flags={[
      SUITES[props.run.suite],
      STATUSES[props.run.status],
      props.run.restarted && "Started Again",
    ]}
    meta={props.run.error}
    wrapMeta
    facts={
      <Stats
        layout="row"
        stats={[
          ["Started By", props.run.requester],
          ...benchmarkRun(props.run),
          ["Asked", dateTime(props.run.at)],
        ]}
      />
    }
  />
);

/** The benchmarks with results, or installed to run, that Show can pick. */
export function useResultSuites() {
  const benchmarks = useBenchmarks();
  return () =>
    RESULTS.filter(
      (suite) =>
        benchmarks.data?.results?.some((b) => b.suite === suite) ||
        benchmarks.data?.runner.installed?.includes(suite),
    );
}

/** Downloads a benchmark result (its raw tool payload when present, else Studio's record) as JSON. */
function downloadBenchmark(b: StoreBenchmark, payload: unknown) {
  const url = URL.createObjectURL(
    new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${b.suite}-${b.model.replace(/[^\w.-]+/g, "-")}-${b.id}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

/** A benchmark's results that `keep` leaves, sorted by `sort`, each with Details and Delete. */
export function BenchmarkResults(props: {
  suite: ResultSuite;
  keep: (model: string, name: string) => boolean;
  sort: (rows: StatRow[]) => {
    rows: StatRow[];
    sorted: string;
    ascending: boolean;
    sortKey: string;
  };
}) {
  const benchmarks = useBenchmarks();
  const remove = useDeleteBenchmark();
  const [deleting, setDeleting] = createSignal<StoreBenchmark>();
  const [viewing, setViewing] = createSignal<StoreBenchmark>();
  const shown = createMemo((prev?: StoreBenchmark) => viewing() ?? prev);
  const of = () =>
    (benchmarks.data?.results ?? []).filter(
      (b) => b.suite === props.suite && props.keep(b.model, b.modelName),
    );
  const table = () =>
    props.sort(
      of().map((b) => ({
        key: String(b.id),
        name: b.modelName,
        flag: b.reasoning ? `Reasoning ${b.reasoning === "on" ? "On" : "Off"}` : b.setup,
        stats: benchmarkResult(b),
        trailing: (
          <div class="flex items-center justify-end gap-0.5">
            <Button size="sm" variant="ghost" label="Details" onClick={() => setViewing(b)}>
              <Icon of={Info} />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              label="Delete Result"
              disabled={remove.isPending}
              onClick={() => setDeleting(b)}
            >
              <Icon of={X} />
            </Button>
          </div>
        ),
      })),
    );
  return (
    <>
      <Group
        collapsible
        title={SUITES[props.suite]}
        note={of().length || undefined}
        empty={!of().length && "No Results"}
      >
        <StatTable
          nameLabel="Model"
          sorted={table().sorted}
          ascending={table().ascending}
          sortKey={table().sortKey}
          rows={table().rows}
        />
      </Group>
      <Show when={shown()}>
        {(b) => (
          <BenchmarkDetailModal
            open={!!viewing()}
            benchmark={b()}
            onClose={() => setViewing(undefined)}
          />
        )}
      </Show>
      <Confirm
        open={deleting()}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title="Delete Benchmark Result"
        action="Delete"
        danger
        onConfirm={(run) => remove.mutate(run.id)}
      >
        <p>The result and its details are removed.</p>
      </Confirm>
    </>
  );
}

/** Shows a stored benchmark run's metrics, tasks and raw tool payload, with JSON export. */
function BenchmarkDetailModal(props: {
  open: boolean;
  benchmark: StoreBenchmark;
  onClose: () => void;
}) {
  const detail = useBenchmarkDetails(() => props.benchmark.id);
  const models = useModels();
  const payload = createMemo(() => detail.data?.details ?? detail.data ?? props.benchmark);
  const pretty = createMemo(() =>
    detail.data?.details !== undefined ? JSON.stringify(detail.data.details, null, 2) : "",
  );
  // Its version and when it ran are the summary's last figures.
  const about = (): Stat[] => [
    ["Benchmark", SUITES[props.benchmark.suite]],
    ["Runs On", props.benchmark.provider === "cloud" ? "Cloud" : "Radiance"],
    props.benchmark.reasoning
      ? ["Reasoning", props.benchmark.reasoning === "on" ? "On" : "Off"]
      : ["Setup", props.benchmark.setup],
  ];
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title={props.benchmark.modelName}
      size="xl"
      actions={
        // Administration › Models opens a model Radiance serves.
        <Show when={ready(models)?.some((m) => m.id === props.benchmark.model)}>
          <RecordLink
            href={`/administration/models?model=${encodeURIComponent(props.benchmark.model)}`}
          />
        </Show>
      }
      footer={
        <DialogFooter
          leading={
            <Button
              variant="secondary"
              disabled={detail.isPending}
              onClick={() => downloadBenchmark(props.benchmark, payload())}
            >
              <Icon of={Download} />
              Export JSON
            </Button>
          }
        >
          <Button onClick={() => props.onClose()}>Done</Button>
        </DialogFooter>
      }
    >
      <div class="space-y-3">
        <Stats stats={about()} />
        <DetailSection title="Summary">
          <Stats stats={benchmarkResult(props.benchmark)} />
        </DetailSection>
        <Show when={detail.isError}>
          <ErrorMessage boxed>
            Could not load benchmark details.{" "}
            <button
              type="button"
              class="cursor-pointer underline"
              onClick={() => void detail.refetch()}
            >
              Try Again
            </button>
          </ErrorMessage>
        </Show>
        <Show when={pretty()}>
          {(json) => (
            <DetailSection title="Raw Results" copy={{ text: json(), label: "Copy JSON" }}>
              <pre class="max-h-96 overflow-auto rounded-lg bg-default p-3 font-mono text-xs leading-relaxed select-text">
                {json()}
              </pre>
            </DetailSection>
          )}
        </Show>
      </div>
    </Modal>
  );
}

/** The benchmark runs waiting or running, at the page's top while there are any, with Stop. */
export function RunsUnderWay() {
  const benchmarks = useBenchmarks();
  const stop = useStopBenchmark();
  const runs = () => (benchmarks.data?.runner.runs ?? []).filter(underWay);
  return (
    <Show when={runs().length}>
      <Group
        title="Running"
        action={
          <Button
            size="sm"
            variant="secondary"
            title="Stops the running benchmark."
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
          >
            Stop
          </Button>
        }
      >
        <For each={runs()} keyed={false}>
          {(r) => <RunRow run={r()} />}
        </For>
      </Group>
    </Show>
  );
}

/** What Administration › Models offers of benchmarks: `open` shows the dialog with those models picked. */
export function useModelBenchmarks(open: (ids: string[]) => void) {
  const benchmarks = useBenchmarks();
  const models = useModels();
  const navigate = useNavigate();
  const runs = () => ready(benchmarks)?.runner.runs ?? [];
  const able = createMemo(() => {
    const installed = ready(benchmarks)?.runner.installed ?? [];
    return new Set(
      (ready(models) ?? []).filter((m) => installed.some((s) => takes(m, s))).map((m) => m.id),
    );
  });
  const measured = createMemo(
    () => new Set((ready(benchmarks)?.results ?? []).map((b) => b.model)),
  );
  const row = (id: string): MenuItem => {
    const run = runOf(runs(), id);
    return {
      label: "Benchmark…",
      description: !run
        ? "Tests its speed and quality."
        : run.status === "running"
          ? "A benchmark is running."
          : "A benchmark is waiting.",
      icon: <Icon of={Timer} />,
      disabled: !!run,
      onSelect: () => open([id]),
    };
  };
  return {
    /** Benchmark…, for a model an installed benchmark takes; while one waits or runs, it says so instead. */
    actions: (id: string) => (able().has(id) ? [row(id)] : []),
    /** Its latest results, once it has some. */
    places: (id: string): MenuItem[] =>
      measured().has(id)
        ? [
            {
              label: "Show in Performance",
              description: "Its speeds and benchmarks.",
              icon: <Icon of={Gauge} />,
              onSelect: () =>
                navigate(`/administration/performance?model=${encodeURIComponent(id)}`),
            },
          ]
        : [],
    /** Benchmark for a selection: on those a benchmark takes and none waits for or runs on, or nothing where none takes any. */
    several: (ids: string[]) => {
      const taken = ids.filter((id) => able().has(id));
      const free = taken.filter((id) => !runOf(runs(), id));
      return taken.length ? { busy: !free.length, run: () => open(free) } : undefined;
    },
  };
}

/** Run Benchmark, on the toolbar's right where a benchmark is installed. */
export function RunBenchmark() {
  const benchmarks = useBenchmarks();
  const [open, setOpen] = createSignal(false);
  return (
    <Show when={benchmarks.data?.runner.installed?.length}>
      <Button variant="secondary" aria-label="Run Benchmark" onClick={() => setOpen(true)}>
        Benchmark
      </Button>
      <BenchmarkDialog open={open()} onOpenChange={setOpen} />
    </Show>
  );
}

/**
 * The benchmarks installed, each running on the models picked one after another, Run All for all of
 * them, and the runs done. Opened on `models`, it lists the benchmarks that take them, starts with
 * them picked and shows what waits and runs, as the page beneath doesn't.
 */
export function BenchmarkDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  models?: string[];
}) {
  const benchmarks = useBenchmarks();
  const run = useRunBenchmark();
  const models = useModels();
  const [quick, setQuick] = createSignal(true);
  const runs = () => ready(benchmarks)?.runner.runs ?? [];
  const installed = () => {
    const picked =
      props.models && (ready(models) ?? []).filter((m) => props.models!.includes(m.id));
    return sortedBy(ready(benchmarks)?.runner.installed ?? [], (s) => SUITES[s]).filter(
      (s) => !picked || picked.some((m) => takes(m, s)),
    );
  };
  const past = () => runs().filter((r) => !underWay(r));
  // Without a suite, each model picked runs every benchmark that takes it.
  const choose = (suite?: StoreSuite) => {
    // One already asked for starts unpicked, so a second press doesn't ask twice.
    const picked = (props.models ?? []).filter((id) => !runOf(runs(), id, suite));
    chooseMany({
      title: "Choose Models",
      action: "Run",
      options: byHeading(
        (ready(models) ?? [])
          .filter((m) => (suite ? [suite] : installed()).some((s) => takes(m, s)))
          .map(localModel),
        (m) => ({
          label: m.name,
          picked: picked.includes(m.id),
          run: () => run.mutate({ model: m.id, quick: quick(), suite }),
        }),
      ),
    });
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Run Benchmark"
      footer={
        <DialogFooter
          leading={
            <Show when={installed().length > 1}>
              <Button
                variant="secondary"
                title="Runs every benchmark on the models picked."
                onClick={() => choose()}
              >
                Run All
              </Button>
            </Show>
          }
        >
          <Button onClick={() => props.onOpenChange(false)}>Done</Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <Group>
          <Show when={installed().some((suite) => suite !== "media")}>
            <SwitchRow
              label="Quick"
              hint="Runs fewer tests; a full run can take hours."
              checked={quick()}
              onChange={setQuick}
            />
          </Show>
          <For each={installed()} keyed={(suite) => suite}>
            {(suite) => (
              <Row label={SUITES[suite()]} hint={TESTS[suite()]}>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Run ${SUITES[suite()]}`}
                  onClick={() => choose(suite())}
                >
                  Run
                </Button>
              </Row>
            )}
          </For>
        </Group>
        <Show when={props.models}>
          <RunsUnderWay />
        </Show>
        <Show when={past().length}>
          <Group title="Past Runs">
            <Preview items={past()}>{(r) => <RunRow run={r} />}</Preview>
          </Group>
        </Show>
      </div>
    </Modal>
  );
}
