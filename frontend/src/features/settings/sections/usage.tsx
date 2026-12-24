import { ChartColumn, RefreshCw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { cloudQueries } from "../../../data/plugins/cloud/queries";
import { dayLabel, long } from "../../../lib/format";
import { persisted } from "../../../lib/persisted";
import { byName, collate, sortedBy } from "../../../lib/sort";
import { useAdmin, useTextCredits, useUsage } from "../../../queries/admin";
import { queryClient } from "../../../queries/client";
import { KINDS } from "../../../queries/models";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Empty } from "../../../ui/empty";
import { type FilterFacet, FilterFacets, FilterPopup } from "../../../ui/filter-popup";
import { Group } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Row } from "../../../ui/row";
import { ShowMenu } from "../../../ui/show-menu";
import { type SortChoice, SortMenu } from "../../../ui/sort-menu";
import { StatTable } from "../../../ui/stat-table";
import { Toolbar } from "../../../ui/toolbar";
import { originName } from "../../gallery/origins";

type Sort = "failed" | "name" | "results" | "time";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "failed", label: "Failed", order: ["Most Failures", "Fewest Failures"] }],
  [{ value: "time", label: "GPU Time", order: ["Most GPU Time", "Least GPU Time"] }],
  [{ value: "name", label: "Name" }],
  [{ value: "results", label: "Results", order: ["Most Results", "Fewest Results"] }],
];

/** A count, or nothing for none. */
const number = (n: number) => (n ? n.toLocaleString("en-AU") : undefined);

const [sorting, setSorting] = persisted("settings-usage-sort", {
  by: "results" as Sort,
  descending: false,
});

/** Usage: results by model and kind, then by origin, over a period, then cloud quota and credit while Cloud runs. */
export default function Usage() {
  const [days, setDays] = createSignal("30");
  const [owner, setOwner] = createSignal("");
  const [kind, setKind] = createSignal("");
  const me = useMe();
  const admin = useAdmin();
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
      .sort((a, b) => b.outputs - a.outputs || collate(originName(a.origin), originName(b.origin)));
  });
  const facets = (): FilterFacet[] => [
    {
      title: "Account",
      value: owner(),
      options: sortedBy(admin.data?.accounts, (a) => a.name).map((a) => ({
        value: String(a.id),
        label: a.name,
      })),
      onChange: setOwner,
    },
    {
      title: "Kind",
      value: kind(),
      // The kinds this period made, A–Z.
      options: sortedBy(
        [...new Set((usage.data ?? []).map((u) => u.kind))].map((value) => ({
          value,
          label: KINDS[value] ?? value,
        })),
        (o) => o.label,
      ),
      onChange: setKind,
    },
  ];
  const reset = () => {
    setOwner("");
    setKind("");
  };
  return (
    <>
      <Toolbar
        noun="Usage"
        start={
          <ShowMenu
            label="Period"
            value={days()}
            options={["7", "30", "90"].map((value) => ({ value, label: `${value} Days` }))}
            onChange={setDays}
          />
        }
        filters={
          <FilterPopup active={facets().filter((f) => f.value).length} onReset={reset}>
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
          <Button
            variant="ghost"
            label="Refresh"
            onClick={() => {
              void usage.refetch();
              void queryClient.refetchQueries({ queryKey: cloudQueries.credits().queryKey });
            }}
          >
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
        <Group title="By Model">
          <StatTable
            rows={rows().map((r) => ({
              key: `${r.kind}\n${r.model}`,
              name: r.name,
              flag: KINDS[r.kind] ?? r.kind,
              stats: [
                ["Results", number(r.outputs)],
                ["Liked", r.starred ? `${Math.round((r.starred / r.marked) * 100)}%` : undefined],
                ["Failed", number(r.failed)],
                // Under half a second rounds to nothing.
                ["GPU Time", r.ms >= 500 ? long(r.ms) : undefined],
              ],
            }))}
          />
        </Group>
        <Show when={origins().length}>
          <Group title="By Origin">
            <StatTable
              rows={origins().map((o) => ({
                key: o.origin,
                name: originName(o.origin),
                stats: [
                  ["Results", number(o.outputs)],
                  ["Failed", number(o.failed)],
                ],
              }))}
            />
          </Group>
        </Show>
      </Show>
      <Show when={hasPlugin(me, "cloud")}>
        <CloudCredits />
      </Show>
    </>
  );
}

/** Each provider's remaining credit. */
function CloudCredits() {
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
    <Show when={accounts().length}>
      <Group title="Providers">
        {/* Providers that report credit and those that only link their dashboard, A–Z together. */}
        <For each={accounts()} keyed={(p) => p.label}>
          {(p) => (
            <Row
              stack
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
    </Show>
  );
}
