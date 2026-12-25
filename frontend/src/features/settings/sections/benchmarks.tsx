import { Gauge, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { BenchmarkEntry, StoreBenchmark, StoreSuite } from "../../../api/types.gen";
import { dateTime } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import { desktop } from "../../../lib/viewport";
import {
  useBenchmarks,
  useDeleteBenchmark,
  useRunBenchmark,
  useStopBenchmark,
} from "../../../queries/admin";
import { useModels } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { chooseMany } from "../../../ui/dialogs";
import { Group, Preview, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { byFamily } from "../../../ui/menu-items";
import { DialogFooter, Modal } from "../../../ui/modal";
import { Row } from "../../../ui/row";
import { StatTable, type StatRow } from "../../../ui/stat-table";
import { SwitchRow } from "../../../ui/switch";
import { benchmarkResult, benchmarkRun } from "./measures";

export const SUITES: Record<StoreSuite, string> = {
  betterbench: "BetterBench",
  media: "Smoke Test",
  mediabench: "MediaBench",
  microbenchmark: "microBenchmark",
  qualitybench: "QualityBench",
};
/** What each benchmark tests on the models picked, which run one after another. */
const TESTS: Record<StoreSuite, string> = {
  betterbench: "Measures the speed of the text models picked.",
  media: "Runs a quick test on the image and video models picked.",
  mediabench: "Measures the speed, memory and quality of the media models picked.",
  microbenchmark: "Scores the answers of the text models picked against their length.",
  qualitybench: "Scores the answers of the text models picked.",
};
const STATUSES: Record<string, string> = {
  failed: "Failed",
  queued: "Waiting",
  running: "Running",
  stopped: "Stopped",
};
const RESULTS = ["betterbench", "mediabench", "microbenchmark", "qualitybench"] as const;
export type ResultSuite = (typeof RESULTS)[number];
const underWay = (r: BenchmarkEntry) => r.status === "queued" || r.status === "running";
const RunRow = (props: { run: BenchmarkEntry }) => (
  <RecordRow
    name={props.run.modelName ?? ""}
    flags={[SUITES[props.run.suite], STATUSES[props.run.status]]}
    meta={[props.run.requester, props.run.error || benchmarkRun(props.run), dateTime(props.run.at)]
      .filter(Boolean)
      .join(" · ")}
    wrapMeta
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

/** A benchmark's results that `keep` leaves, sorted by `sort`, each with Delete. */
export function BenchmarkResults(props: {
  suite: ResultSuite;
  keep: (model: string, name: string) => boolean;
  sort: (rows: StatRow[]) => { rows: StatRow[]; sorted: string; sortKey: string };
}) {
  const benchmarks = useBenchmarks();
  const remove = useDeleteBenchmark();
  const [deleting, setDeleting] = createSignal<StoreBenchmark>();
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
          <Button
            size="sm"
            variant="ghost"
            label="Delete Result"
            disabled={remove.isPending}
            onClick={() => setDeleting(b)}
          >
            <Icon of={X} />
          </Button>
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
          sortKey={table().sortKey}
          rows={table().rows}
        />
      </Group>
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

/**
 * Run Benchmark, on the toolbar's right where a benchmark is installed: a dialog of the benchmarks,
 * each running on the models picked one after another, and the runs done.
 */
export function RunBenchmark() {
  const benchmarks = useBenchmarks();
  const run = useRunBenchmark();
  const models = useModels();
  const [open, setOpen] = createSignal(false);
  const [quick, setQuick] = createSignal(true);
  const installed = () => sortedBy(benchmarks.data?.runner.installed ?? [], (s) => SUITES[s]);
  const past = () => (benchmarks.data?.runner.runs ?? []).filter((r) => !underWay(r));
  const choose = (suite: StoreSuite) =>
    chooseMany({
      title: "Choose Models",
      action: "Run",
      options: byFamily(
        (models.data ?? [])
          .filter(
            (m) =>
              !m.id.startsWith("cloud/") &&
              (suite === "media" || suite === "mediabench"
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
      {/* A phone's toolbar has room for its icon alone. */}
      <Button
        variant={desktop() ? "secondary" : "ghost"}
        label={desktop() ? undefined : "Run Benchmark"}
        aria-label="Run Benchmark"
        onClick={() => setOpen(true)}
      >
        <Show when={desktop()} fallback={<Icon of={Gauge} />}>
          Benchmark
        </Show>
      </Button>
      <Modal
        open={open()}
        onOpenChange={setOpen}
        title="Run Benchmark"
        footer={
          <DialogFooter>
            <Button onClick={() => setOpen(false)}>Done</Button>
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
          <Show when={past().length}>
            <Group title="Past Runs">
              <Preview items={past()}>{(r) => <RunRow run={r} />}</Preview>
            </Group>
          </Show>
        </div>
      </Modal>
    </Show>
  );
}
