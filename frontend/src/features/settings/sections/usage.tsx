import { RefreshCw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { cloudQueries } from "../../../data/plugins/cloud/queries";
import { count, dayLabel, long, resets } from "../../../lib/format";
import { persisted } from "../../../lib/persisted";
import { sortedBy } from "../../../lib/sort";
import { useAdmin, useTextCredits, useUsage } from "../../../queries/admin";
import { queryClient } from "../../../queries/client";
import { modelName, useCloudUsage, useModels } from "../../../queries/models";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Meter } from "../../../ui/progress";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { Select } from "../../../ui/select";
import { type SortChoice, SortMenu } from "../../../ui/sort-menu";
import { originName } from "../../gallery/origins";

type Sort = "failed" | "name" | "results" | "time";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "failed", label: "Failed", order: ["Most First", "Fewest First"] }],
  [{ value: "time", label: "GPU Time", order: ["Longest First", "Shortest First"] }],
  [{ value: "name", label: "Name", order: ["A–Z", "Z–A"] }],
  [{ value: "results", label: "Results", order: ["Most First", "Fewest First"] }],
];
const KINDS: Record<string, string> = {
  audio: "Audio",
  image: "Images",
  upscale: "Upscales",
  video: "Videos",
};

const [sorting, setSorting] = persisted("settings-usage-sort", {
  by: "results" as Sort,
  descending: false,
});

/** Usage: results by model and kind, then by origin, over a period, then cloud quota and credit while Cloud runs. */
export default function Usage() {
  const [days, setDays] = createSignal("30");
  const [owner, setOwner] = createSignal("");
  const me = useMe();
  const admin = useAdmin();
  const usage = useUsage(() => Number(days()), owner);
  const models = useModels();
  const rows = createMemo(() => {
    const by = new Map<
      string,
      {
        model: string;
        kind: string;
        outputs: number;
        starred: number;
        marked: number;
        failed: number;
        // Time on Radiance's GPUs; the cloud's isn't GPU time here.
        ms: number;
      }
    >();
    for (const u of usage.data ?? []) {
      const key = `${u.kind}\n${u.model}`;
      const t = by.get(key) ?? {
        model: u.model,
        kind: u.kind,
        outputs: 0,
        starred: 0,
        marked: 0,
        failed: 0,
        ms: 0,
      };
      by.set(key, {
        ...t,
        outputs: t.outputs + u.outputs,
        starred: t.starred + u.starred,
        marked: t.marked + u.marked,
        failed: t.failed + u.failed,
        ms: t.ms + (u.provider === "cloud" ? 0 : u.milliseconds),
      });
    }
    const name = (id: string) => modelName(models.data, id);
    const names = (a: { model: string }, b: { model: string }) =>
      name(a.model).localeCompare(name(b.model));
    const most = (of: (r: { outputs: number; failed: number; ms: number }) => number) =>
      [...by.values()].sort((a, b) => of(b) - of(a) || names(a, b));
    const sorted = {
      failed: () => most((r) => r.failed),
      name: () => [...by.values()].sort(names),
      results: () => most((r) => r.outputs),
      time: () => most((r) => r.ms),
    }[sorting.by]();
    return sorting.descending ? sorted.reverse() : sorted;
  });
  const most = () => Math.max(1, ...rows().map((r) => r.outputs));
  const origins = createMemo(() => {
    const by = new Map<string, { outputs: number; failed: number }>();
    for (const u of usage.data ?? []) {
      const t = by.get(u.origin) ?? { outputs: 0, failed: 0 };
      by.set(u.origin, {
        outputs: t.outputs + u.outputs,
        failed: t.failed + u.failed,
      });
    }
    return [...by]
      .map(([origin, t]) => ({ origin, ...t }))
      .sort(
        (a, b) => b.outputs - a.outputs || originName(a.origin).localeCompare(originName(b.origin)),
      );
  });
  return (
    <>
      <div class="flex items-center justify-between gap-2">
        <SortMenu
          groups={SORTS}
          value={sorting.by}
          onChange={(by) => setSorting({ by })}
          descending={sorting.descending}
          onDescending={(descending) => setSorting({ descending })}
          fallback="results"
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            void usage.refetch();
            for (const q of [cloudQueries.credits(), cloudQueries.usage()])
              void queryClient.refetchQueries({ queryKey: q.queryKey });
          }}
        >
          <Icon of={RefreshCw} />
          Refresh
        </Button>
      </div>
      <Group
        title="By Model"
        action={
          <Segmented
            label="Period"
            value={days()}
            onChange={setDays}
            options={["7", "30", "90"].map((value) => ({
              value,
              label: <span class="whitespace-nowrap">{value} Days</span>,
            }))}
          />
        }
      >
        <Row label="Account" hint="Whose work By Model and By Origin count." stack>
          <Select
            label="Account"
            value={owner()}
            options={[
              { value: "", label: "Everyone" },
              ...sortedBy(admin.data?.accounts, (a) => a.name).map((a) => ({
                value: String(a.id),
                label: a.name,
              })),
            ]}
            onChange={setOwner}
          />
        </Row>
        <For
          each={rows()}
          keyed={(r) => `${r.kind}\n${r.model}`}
          fallback={<Empty>No results in this period.</Empty>}
        >
          {(r) => (
            <div class="space-y-1.5 py-3">
              <div class="flex justify-between gap-3 text-sm">
                <span class="min-w-0">
                  <span class="block truncate">{modelName(models.data, r().model)}</span>
                  <span class="block truncate text-xs text-muted tabular-nums">
                    {KINDS[r().kind] ?? r().kind}
                    {r().ms ? ` · ${long(r().ms)} GPU` : ""}
                  </span>
                </span>
                <span class="shrink-0 text-muted tabular-nums">
                  {count(r().outputs, "result")}
                  {r().marked ? ` · ${Math.round((r().starred / r().marked) * 100)}% liked` : ""}
                  {r().failed ? ` · ${r().failed} failed` : ""}
                </span>
              </div>
              <Meter
                label={`${modelName(models.data, r().model)} ${KINDS[r().kind] ?? r().kind} Results`}
                value={r().outputs}
                max={most()}
              />
            </div>
          )}
        </For>
      </Group>
      <Show when={origins().length}>
        <Group
          title="By Origin"
          hint="Where the work was started, such as the composer, Chat or Dream."
        >
          <For each={origins()} keyed={(o) => o.origin}>
            {(o) => (
              <Row label={originName(o().origin)}>
                <span class="text-sm text-muted tabular-nums">
                  {count(o().outputs, "result")}
                  {o().failed ? ` · ${o().failed} failed` : ""}
                </span>
              </Row>
            )}
          </For>
        </Group>
      </Show>
      <Show when={hasPlugin(me, "cloud")}>
        <CloudCredits />
      </Show>
    </>
  );
}

/** The shared daily quota and each provider's remaining credit. */
function CloudCredits() {
  const quota = useCloudUsage();
  const credits = useTextCredits();
  const accounts = () =>
    sortedBy(
      [
        ...(credits.data?.providers ?? []).map((p) => ({
          label: p.label,
          reason: p.reason,
          amounts: p.amounts,
          used: p.used,
          resetsAt: p.resetsAt,
          reported: true,
          url: p.dashboardUrl,
        })),
        ...(credits.data?.dashboards ?? []).map((d) => ({
          label: d.label,
          reason: undefined,
          amounts: undefined,
          used: undefined,
          resetsAt: undefined,
          reported: false,
          url: d.url,
        })),
      ],
      (p) => p.label,
    );
  return (
    <>
      <Group title="Cloud Generations">
        <Row label="Today" hint={resets(quota.data?.resetsAt ?? "")}>
          <span class="text-sm tabular-nums">
            {quota.data?.used} of {quota.data?.limit}
          </span>
        </Row>
      </Group>
      <Group title="Providers">
        {/* Providers that report credit and those that only link their dashboard, A–Z together. */}
        <For each={accounts()} keyed={(p) => p.label}>
          {(p) => (
            <Row
              label={p().label}
              hint={
                p().reported
                  ? (p().reason ??
                    ([
                      // Grok's weekly credits are nearly used, so Studio holds cloud work back.
                      credits.data?.held && p().used !== undefined && "Running Locally",
                      p().resetsAt && `Resets ${dayLabel(Date.parse(p().resetsAt!))}`,
                    ]
                      .filter(Boolean)
                      .join(" · ") ||
                      undefined))
                  : "Credit isn't reported here."
              }
            >
              <Show when={p().reported}>
                <span class="text-sm tabular-nums">
                  {p().used === undefined
                    ? p()
                        .amounts?.map(
                          (a) =>
                            `${a.available.toLocaleString("en-AU", { style: "currency", currency: a.currency })} left`,
                        )
                        .join(", ")
                    : `${Math.max(0, 100 - Math.round(p().used!))}% of weekly credits left`}
                </span>
              </Show>
              <Show when={p().url}>
                {(url) => (
                  <Button
                    as="a"
                    size="sm"
                    variant="secondary"
                    href={url()}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open
                  </Button>
                )}
              </Show>
            </Row>
          )}
        </For>
      </Group>
    </>
  );
}
