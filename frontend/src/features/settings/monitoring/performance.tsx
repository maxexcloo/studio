import { createMemo, For, Show } from "solid-js";

import { kept } from "../../../lib/history/entry";
import { matches } from "../../../lib/lists/search";
import { collate } from "../../../lib/lists/sort";
import { persisted } from "../../../lib/saved/persisted";
import { count } from "../../../lib/values/format";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { KINDS, useModels } from "../../../queries/models/models";
import { ShowMenu, Toolbar } from "../../../ui/bars/toolbar";
import { FacetChips } from "../../../ui/filters/active-filters";
import { type FilterFacet, FilterFacets } from "../../../ui/filters/filter-facets";
import { FilterPopup } from "../../../ui/filters/filter-popup";
import { byLabel } from "../../../ui/menus/menu-items";
import { SortMenu, type SortChoice } from "../../../ui/menus/sort-menu";
import { Group } from "../../../ui/rows/group";
import { StatTable, type StatRow } from "../../../ui/rows/stat-table";
import {
  BenchmarkResults,
  RunBenchmark,
  RunsUnderWay,
  SUITES,
  useResultSuites,
} from "./benchmarks";
import { averages, fleetTimes, JOBS, traffic } from "./measures";
import { usePerformance } from "./queries";

type Sort = "name" | "runs" | "average" | "slow";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "name", label: "Name" }],
  [{ value: "runs", label: "Runs", order: ["Most Runs", "Fewest Runs"] }],
  [{ value: "average", label: "Average", order: ["Shortest Average", "Longest Average"] }],
  [{ value: "slow", label: "Slow", order: ["Shortest Slow", "Longest Slow"] }],
];
/** The column each sort reads in a table, the first one the table has. */
const COLUMNS: Record<Exclude<Sort, "name">, string[]> = {
  runs: ["Runs", "Requests"],
  average: ["Median", "Average"],
  slow: ["Slow"],
};
const [sorting, setSorting] = persisted("performance-sort", {
  by: "name" as Sort,
  descending: false,
});
const PERIODS = ["7", "30"].map((value) => ({ value, label: `${value} Days` }));
const NO_FILTERS = { kind: "", family: "", where: "" };

/** Performance: how fast each model runs here, Radiance's own timings, the cloud gateway's and benchmarks. */
export default function Performance() {
  const [show, setShow] = kept("performance:show", "");
  const [days, setDays] = kept("performance:days", "30");
  const [q, setQ] = kept("performance:q", "");
  const [filters, setFilters] = kept("performance:filters", NO_FILTERS);
  const performance = usePerformance(() => Number(days()));
  const models = useModels();
  const me = useMe();
  const suites = useResultSuites();
  const modelOf = createMemo(() => new Map((models.data ?? []).map((m) => [m.id, m])));
  // A text model's runs are recorded by job, so its kind is its card's.
  const kindOf = (model: string, kind?: string) =>
    KINDS[kind ?? ""] ?? KINDS[modelOf().get(model)?.capabilities.kind ?? ""] ?? "";
  const familyOf = (model: string) => modelOf().get(model)?.familyName ?? "";
  const whereOf = (model: string) => (model.startsWith("cloud/") ? "cloud" : "local");
  const keep = (model: string, name: string, kind?: string) =>
    matches(name, q()) &&
    (!filters().kind || kindOf(model, kind) === filters().kind) &&
    (!filters().family || familyOf(model) === filters().family) &&
    (!filters().where || whereOf(model) === filters().where);
  // A model's jobs follow A–Z under its name.
  const byName = (a: StatRow, b: StatRow) =>
    collate(a.name, b.name) || collate(a.flag ?? "", b.flag ?? "");
  // Every table sorts at once: by the sort's column where it has one, else by name.
  const sort = (rows: StatRow[]) => {
    const value = (r: StatRow, label: string) => r.stats.find(([l]) => l === label)?.[2];
    const by = sorting.by;
    const label =
      by === "name"
        ? undefined
        : COLUMNS[by].find((l) => rows.some((r) => value(r, l) !== undefined));
    const sortKey = `${by}:${sorting.descending}`;
    if (!label)
      return {
        rows: rows.toSorted((a, b) => (sorting.descending ? -1 : 1) * byName(a, b)),
        sorted: "Name",
        ascending: !sorting.descending,
        sortKey,
      };
    // Most runs first, and the shortest times; the other direction turns them over.
    const sign = (by === "runs" ? -1 : 1) * (sorting.descending ? -1 : 1);
    const missing = sign > 0 ? Infinity : -Infinity;
    return {
      rows: rows.toSorted(
        (a, b) =>
          sign * ((value(a, label) ?? missing) - (value(b, label) ?? missing)) || byName(a, b),
      ),
      sorted: label,
      ascending: sign > 0,
      sortKey,
    };
  };
  const averaged = () =>
    sort(
      (performance.data?.models ?? [])
        .filter((m) => keep(m.model, m.modelName, m.kind))
        .map((m) => ({
          key: `${m.kind} ${m.model}`,
          name: m.modelName,
          flag: JOBS[m.kind] ?? KINDS[m.kind] ?? m.kind,
          stats: averages(m),
        })),
    );
  const fleet = () =>
    sort(
      (performance.data?.fleet ?? [])
        .filter((f) => fleetTimes(f).some(([, v]) => v) && keep(f.model, f.modelName))
        .map((f) => ({ key: f.model, name: f.modelName, stats: fleetTimes(f) })),
    );
  const gateway = () =>
    sort(
      (performance.data?.gateway?.models ?? [])
        .filter((t) => keep(t.model, t.modelName ?? ""))
        .map((t) => ({ key: t.model, name: t.modelName ?? "", stats: traffic(t) })),
    );
  // What Show offers, All first and the rest A–Z: only what has something to show.
  const views = () => [
    { value: "", label: "All" },
    ...byLabel([
      ...(performance.data?.models?.length ? [{ value: "averages", label: "Averages" }] : []),
      ...(performance.data?.gateway ? [{ value: "gateway", label: "Cloud Gateway" }] : []),
      ...((performance.data?.fleet ?? []).some((f) => fleetTimes(f).some(([, v]) => v))
        ? [{ value: "fleet", label: "Radiance Now" }]
        : []),
      ...suites().map((s) => ({ value: s, label: SUITES[s] })),
    ]),
  ];
  const view = () => (views().some((v) => v.value === show()) ? show() : "");
  const shows = (key: string) => !view() || view() === key;
  const choices = (of: (model: string) => string, values: string[]) =>
    [...new Set(values.map(of).filter(Boolean))].sort(collate).map((v) => ({ value: v, label: v }));
  const allModels = () => [
    ...(performance.data?.models ?? []).map((m) => m.model),
    ...(performance.data?.fleet ?? []).map((f) => f.model),
    ...(performance.data?.gateway?.models ?? []).map((t) => t.model),
  ];
  const reset = () => setFilters(NO_FILTERS);
  const facets = (): FilterFacet[] =>
    [
      {
        key: "kind" as const,
        title: "Kind",
        options: [
          ...new Set([
            ...(performance.data?.models ?? []).map((m) => kindOf(m.model, m.kind)),
            ...allModels().map((m) => kindOf(m)),
          ]),
        ]
          .filter(Boolean)
          .sort(collate)
          .map((v) => ({ value: v, label: v })),
      },
      { key: "family" as const, title: "Family", options: choices(familyOf, allModels()) },
      ...(hasPlugin(me, "cloud")
        ? [
            {
              key: "where" as const,
              title: "Runs",
              options: [
                { value: "local", label: "Local" },
                { value: "cloud", label: "Cloud" },
              ].filter(
                (o) =>
                  filters().where === o.value || allModels().some((m) => whereOf(m) === o.value),
              ),
            },
          ]
        : []),
    ]
      .filter((f) => f.options.length > 1 || filters()[f.key])
      .map((f) => ({
        title: f.title,
        value: filters()[f.key],
        options: f.options,
        onChange: (v: string) => setFilters({ ...filters(), [f.key]: v }),
      }));
  const active = () => Object.values(filters()).filter(Boolean).length;
  // The models the tables shown list, once each, for the count beside search.
  const listed = () =>
    new Set(
      [
        ...(shows("averages") ? averaged().rows : []),
        ...(shows("gateway") ? gateway().rows : []),
        ...(shows("fleet") ? fleet().rows : []),
      ].map((r) => r.name),
    ).size;
  const narrowed = () => !!q().trim() || !!active();
  return (
    <>
      <Toolbar
        noun="Models"
        q={q()}
        onQ={setQ}
        count={listed() ? count(listed(), "Model") : undefined}
        start={
          <>
            <ShowMenu value={view()} options={views()} onChange={setShow} />
            <ShowMenu label="Period" value={days()} options={PERIODS} onChange={setDays} />
          </>
        }
        filters={
          <FilterPopup active={active()} disabled={!facets().length && !active()} onReset={reset}>
            <FilterFacets facets={facets()} />
          </FilterPopup>
        }
        sort={
          <SortMenu
            groups={SORTS}
            value={sorting.by}
            fallback="name"
            onChange={(by) => setSorting({ by })}
            descending={sorting.descending}
            onDescending={(descending) => setSorting({ descending })}
          />
        }
        primary={<RunBenchmark />}
      />
      <FacetChips facets={facets()} onReset={reset} />
      <RunsUnderWay />
      <Show when={shows("averages")}>
        <Group
          collapsible
          title="Averages"
          note={averaged().rows.length || undefined}
          empty={
            !averaged().rows.length &&
            (narrowed() && performance.data?.models?.length ? "No Matches" : "No Runs")
          }
        >
          <StatTable
            nameLabel="Model"
            sorted={averaged().sorted}
            ascending={averaged().ascending}
            sortKey={averaged().sortKey}
            rows={averaged().rows}
          />
        </Group>
      </Show>
      <Show when={performance.data?.gateway && shows("gateway")}>
        <Group
          collapsible
          title="Cloud Gateway"
          note={gateway().rows.length || undefined}
          empty={
            !gateway().rows.length &&
            (narrowed() && performance.data?.gateway?.models?.length
              ? "No Matches"
              : performance.data?.gateway?.available
                ? "No Requests"
                : "Metrics Unavailable")
          }
        >
          <StatTable
            nameLabel="Model"
            sorted={gateway().sorted}
            ascending={gateway().ascending}
            sortKey={gateway().sortKey}
            rows={gateway().rows}
          />
        </Group>
      </Show>
      <Show when={fleet().rows.length && shows("fleet")}>
        <Group collapsible title="Radiance Now" note={fleet().rows.length}>
          <StatTable
            nameLabel="Model"
            sorted={fleet().sorted}
            ascending={fleet().ascending}
            sortKey={fleet().sortKey}
            rows={fleet().rows}
          />
        </Group>
      </Show>
      <For each={suites().filter(shows)}>
        {(suite) => <BenchmarkResults suite={suite} keep={keep} sort={sort} />}
      </For>
    </>
  );
}
