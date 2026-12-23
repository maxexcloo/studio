import { X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { StoreBenchmark, StoreSuite } from "../../../api/types.gen";
import { dateTime } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import {
  useBenchmarks,
  useDeleteBenchmark,
  usePerformance,
  useRunBenchmark,
  useStopBenchmark,
} from "../../../queries/admin";
import { useModels } from "../../../queries/models";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { chooseMany } from "../../../ui/dialogs";
import { Group, PageControls, Preview, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { byFamily } from "../../../ui/menu-items";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { StatTable } from "../../../ui/stat-table";
import { SwitchRow } from "../../../ui/switch";
import { averages, benchmarkResult, benchmarkRun, fleetTimes, traffic } from "./measures";

const KINDS: Record<string, string> = {
  audio: "Audio",
  chat: "Text",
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
/** What each benchmark tests on the models picked, which run one after another. */
const TESTS: Record<StoreSuite, string> = {
  betterbench: "Measures the speed of the text models picked.",
  media: "Runs a quick test on the image and video models picked.",
  mediabench: "Measures the speed, memory and quality of the media models picked.",
  qualitybench: "Scores the answers of the text models picked.",
};

/** Performance: how fast each model runs here, Radiance's own timings, the cloud gateway's and benchmarks. */
export default function Performance() {
  const [days, setDays] = createSignal("30");
  const performance = usePerformance(() => Number(days()));
  const me = useMe();
  const fleet = () =>
    (performance.data?.fleet ?? []).filter((f) => fleetTimes(f).some(([, value]) => value));
  return (
    <>
      <PageControls>
        <Segmented
          label="Period"
          value={days()}
          onChange={setDays}
          options={["7", "30"].map((value) => ({
            value,
            label: `${value} Days`,
          }))}
        />
      </PageControls>
      <Group
        title="Averages"
        hint={`Times include any wait at Radiance${
          hasPlugin(me, "cloud") ? " or the cloud" : ""
        }. Slow is the time 95% of runs finish within.`}
        empty={!performance.data?.models?.length && "No runs in this period."}
      >
        <StatTable
          sorted="Name"
          rows={sortedBy(performance.data?.models, (m) => m.modelName).map((m) => ({
            key: `${m.kind} ${m.model}`,
            name: m.modelName,
            flag: KINDS[m.kind] ?? m.kind,
            stats: averages(m),
          }))}
        />
      </Group>
      <Show when={fleet().length}>
        <Group title="Radiance Now" hint="Each model's last load, park and restore.">
          <StatTable
            sorted="Name"
            rows={sortedBy(fleet(), (f) => f.modelName).map((f) => ({
              key: f.model,
              name: f.modelName,
              stats: fleetTimes(f),
            }))}
          />
        </Group>
      </Show>
      <Show when={performance.data?.gateway}>
        {(gateway) => (
          <Group
            title="Cloud Gateway"
            hint="Every client's requests since the gateway started."
            empty={
              !gateway().models?.length &&
              (gateway().available ? "No requests yet." : "Gateway metrics are unavailable.")
            }
          >
            <StatTable
              sorted="Name"
              rows={sortedBy(gateway().models, (t) => t.modelName ?? "").map((t) => ({
                key: t.model,
                name: t.modelName ?? "",
                stats: traffic(t),
              }))}
            />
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
          <Group
            title={SUITES[suite]}
            empty={!of(suite).length && `No ${SUITES[suite]} results yet.`}
          >
            <StatTable
              sorted="Ran"
              rows={of(suite).map((b) => ({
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
              }))}
            />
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
        <For each={installed()}>
          {(suite) => (
            <Row label={SUITES[suite]} hint={TESTS[suite]}>
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Run ${SUITES[suite]}`}
                onClick={() => choose(suite)}
              >
                Run
              </Button>
            </Row>
          )}
        </For>
        <Preview
          items={runs()}
          action={
            runs().some((r) => r.status === "queued" || r.status === "running") && (
              <Button
                size="sm"
                variant="secondary"
                title="Stops the benchmark runs still waiting or running."
                disabled={stop.isPending}
                onClick={() => stop.mutate()}
              >
                Stop
              </Button>
            )
          }
        >
          {(r) => (
            <RecordRow
              name={r.modelName ?? ""}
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
