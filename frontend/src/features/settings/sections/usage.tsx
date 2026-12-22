import { createMemo, createSignal, For, Show } from "solid-js";

import { count, dayLabel, resets } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import { useAdmin, useTextCredits, useUsage } from "../../../queries/admin";
import { modelName, useCloudUsage, useModels } from "../../../queries/models";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Meter } from "../../../ui/progress";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { Select } from "../../../ui/select";
import { originName } from "../../gallery/origins";

/** Usage: results by model, then by origin, over a period, then cloud quota and credit while Cloud runs. */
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
      { outputs: number; starred: number; marked: number; failed: number }
    >();
    for (const u of usage.data ?? []) {
      const t = by.get(u.model) ?? {
        outputs: 0,
        starred: 0,
        marked: 0,
        failed: 0,
      };
      by.set(u.model, {
        outputs: t.outputs + u.outputs,
        starred: t.starred + u.starred,
        marked: t.marked + u.marked,
        failed: t.failed + u.failed,
      });
    }
    const name = (id: string) => modelName(models.data, id);
    return [...by]
      .map(([model, t]) => ({ model, ...t }))
      .sort((a, b) => b.outputs - a.outputs || name(a.model).localeCompare(name(b.model)));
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
      <Group
        title="By Model"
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
        <Row label="Account" stack>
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
          keyed={(r) => r.model}
          fallback={<Empty>No results in this period.</Empty>}
        >
          {(r) => (
            <div class="space-y-1.5 py-3">
              <div class="flex justify-between gap-3 text-sm">
                <span class="truncate">{modelName(models.data, r().model)}</span>
                <span class="text-muted tabular-nums">
                  {count(r().outputs, "result")}
                  {r().marked ? ` · ${Math.round((r().starred / r().marked) * 100)}% liked` : ""}
                  {r().failed ? ` · ${r().failed} failed` : ""}
                </span>
              </div>
              <Meter
                label={`${modelName(models.data, r().model)} Results`}
                value={r().outputs}
                max={most()}
              />
            </div>
          )}
        </For>
      </Group>
      <Show when={origins().length}>
        <Group title="By Origin">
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
                    (p().resetsAt ? `Resets ${dayLabel(Date.parse(p().resetsAt!))}` : undefined))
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
                    : `${Math.max(0, 100 - Math.round(p().used!))}% of Weekly Credits Left`}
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
