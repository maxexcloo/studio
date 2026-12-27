import { ChartColumn, RefreshCw } from "lucide";
import { createMemo, createSignal, Show } from "solid-js";

import { persisted } from "../../../lib/persisted";
import { byName, collate, sortedBy } from "../../../lib/sort";
import { useAdmin, useUsage } from "../../../queries/admin";
import { KINDS } from "../../../queries/models";
import { useDeployment } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Empty } from "../../../ui/empty";
import { type FilterFacet, FilterFacets } from "../../../ui/filter-facets";
import { FilterPopup } from "../../../ui/filter-popup";
import { Group } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { ShowMenu } from "../../../ui/show-menu";
import { type SortChoice, SortMenu } from "../../../ui/sort-menu";
import { StatTable } from "../../../ui/stat-table";
import { Toolbar } from "../../../ui/toolbar";
import { originName } from "../../gallery/origins";

type Sort = "failed" | "name" | "results" | "time";
/** The model table's column each sort goes by. */
const COLUMNS: Record<Sort, string> = {
  failed: "Failed",
  name: "Model",
  results: "Results",
  time: "GPU Time",
};
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "failed", label: "Failed", order: ["Most Failures", "Fewest Failures"] }],
  [{ value: "time", label: "GPU Time", order: ["Most GPU Time", "Least GPU Time"] }],
  [{ value: "name", label: "Name" }],
  [{ value: "results", label: "Results", order: ["Most Results", "Fewest Results"] }],
];

/** A count, or nothing for none. */
const number = (n: number) => (n ? n.toLocaleString("en-AU") : undefined);

/** The unit a column of times shares, by its longest: hours, minutes or seconds. */
const unitOf = (ms: number) =>
  ms >= 7_200_000
    ? { ms: 3_600_000, name: "h" }
    : ms >= 120_000
      ? { ms: 60_000, name: "min" }
      : { ms: 1000, name: "s" };
/** A time to a tenth of its unit, or nothing where that is zero. */
const amount = (n: number) =>
  n < 0.05 ? undefined : n.toLocaleString("en-AU", { maximumFractionDigits: 1 });

const [sorting, setSorting] = persisted("settings-usage-sort", {
  by: "results" as Sort,
  descending: false,
});

/** Usage: results by model and kind, then by origin, over a period. */
export default function Usage() {
  const [days, setDays] = createSignal("30");
  const [owner, setOwner] = createSignal("");
  const [kind, setKind] = createSignal("");
  const admin = useAdmin();
  const deployment = useDeployment();
  const usage = useUsage(() => Number(days()), owner);
  const rows = createMemo(() => {
    const by = new Map<
      string,
      {
        model: string;
        name: string;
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
      if (kind() && u.kind !== kind()) continue;
      const key = `${u.kind}\n${u.model}`;
      const t = by.get(key) ?? {
        model: u.model,
        name: u.modelName,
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
    const most = (of: (r: { outputs: number; failed: number; ms: number }) => number) =>
      [...by.values()].sort((a, b) => of(b) - of(a) || byName(a, b));
    const sorted = {
      failed: () => most((r) => r.failed),
      name: () => [...by.values()].sort(byName),
      results: () => most((r) => r.outputs),
      time: () => most((r) => r.ms),
    }[sorting.by]();
    return sorting.descending ? sorted.reverse() : sorted;
  });
  const unit = createMemo(() => unitOf(Math.max(0, ...rows().map((r) => r.ms))));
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
      .filter((o) => o.outputs || o.failed)
      .sort((a, b) => b.outputs - a.outputs || collate(originName(a.origin), originName(b.origin)));
  });
  const facets = (): FilterFacet[] => {
    const accounts = sortedBy(admin.data?.accounts, (a) => a.name).map((a) => ({
      value: String(a.id),
      label: a.name,
    }));
    const kinds = sortedBy(
      [...new Set([...(usage.data ?? []).map((u) => u.kind), ...(kind() ? [kind()] : [])])].map(
        (value) => ({
          value,
          label: KINDS[value] ?? value,
        }),
      ),
      (o) => o.label,
    );
    return [
      ...(!deployment.data?.singleUser && (accounts.length > 1 || owner())
        ? [
            {
              title: "Account",
              value: owner(),
              options: accounts,
              onChange: setOwner,
            },
          ]
        : []),
      ...(kinds.length > 1 || kind()
        ? [
            {
              title: "Kind",
              value: kind(),
              // The kinds this period made, A–Z.
              options: kinds,
              onChange: setKind,
            },
          ]
        : []),
    ];
  };
  const reset = () => {
    setOwner("");
    setKind("");
  };
  return (
    <>
      <Toolbar
        noun="Usage"
        start={
          <>
            {/* The page's title leads the row on a wide screen; a phone's header names it. */}
            <h2 class="mr-2 hidden text-lg font-medium md:block">Usage</h2>
            <ShowMenu
              label="Period"
              value={days()}
              options={["7", "30", "90"].map((value) => ({ value, label: `${value} Days` }))}
              onChange={setDays}
            />
          </>
        }
        filters={
          <FilterPopup
            active={facets().filter((f) => f.value).length}
            disabled={!facets().length && !owner() && !kind()}
            onReset={reset}
          >
            <FilterFacets facets={facets()} />
          </FilterPopup>
        }
        sort={
          <SortMenu
            groups={SORTS}
            value={sorting.by}
            onChange={(by) => setSorting({ by })}
            descending={sorting.descending}
            onDescending={(descending) => setSorting({ descending })}
            fallback="results"
          />
        }
        tools={
          <Button variant="ghost" label="Refresh" onClick={() => void usage.refetch()}>
            <Icon of={RefreshCw} />
          </Button>
        }
      />
      <Show
        when={usage.isPending || rows().length}
        fallback={
          owner() || kind() ? (
            <Empty>No Matches</Empty>
          ) : (
            <Empty icon={ChartColumn} hint={`What everyone makes over ${days()} days shows here.`}>
              No Usage Yet
            </Empty>
          )
        }
      >
        <Group collapsible title="By Model" note={rows().length || undefined}>
          <StatTable
            nameLabel="Model"
            sorted={COLUMNS[sorting.by]}
            ascending={(sorting.by === "name") !== sorting.descending}
            sortKey={`${sorting.by}:${sorting.descending}`}
            rows={rows().map((r) => ({
              key: `${r.kind}\n${r.model}`,
              name: r.name,
              flag: KINDS[r.kind] ?? r.kind,
              stats: [
                ["Results", number(r.outputs), r.outputs || undefined],
                [
                  "Liked",
                  r.starred ? String(Math.round((r.starred / r.marked) * 100)) : undefined,
                  r.starred ? r.starred / r.marked : undefined,
                  "%",
                ],
                ["Failed", number(r.failed), r.failed || undefined],
                ["GPU Time", amount(r.ms / unit().ms), r.ms || undefined, unit().name],
              ],
            }))}
          />
        </Group>
        <Show when={origins().length}>
          <Group collapsible title="By Origin" note={origins().length}>
            <StatTable
              nameLabel="Origin"
              sorted="Results"
              rows={origins().map((o) => ({
                key: o.origin,
                name: originName(o.origin),
                stats: [
                  ["Results", number(o.outputs), o.outputs || undefined],
                  ["Failed", number(o.failed), o.failed || undefined],
                ],
              }))}
            />
          </Group>
        </Show>
      </Show>
    </>
  );
}
