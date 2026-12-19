import { createMemo, createSignal, For, Show } from "solid-js";

import { resets } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import { useAdmin, useTextCredits, useUsage } from "../../../queries/admin";
import { modelName, useCloudUsage, useModels } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { Select } from "../../../ui/select";

/** Usage: results by model over a period. */
export default function Usage() {
  const [days, setDays] = createSignal("30");
  const [owner, setOwner] = createSignal("");
  const admin = useAdmin();
  const usage = useUsage(() => Number(days()), owner);
  const models = useModels();
  const rows = createMemo(() => {
    const by = new Map<
      string,
      { outputs: number; starred: number; marked: number; failed: number }
    >();
    for (const u of usage.data ?? []) {
      const t = by.get(u.model) ?? { outputs: 0, starred: 0, marked: 0, failed: 0 };
      by.set(u.model, {
        outputs: t.outputs + u.outputs,
        starred: t.starred + u.starred,
        marked: t.marked + u.marked,
        failed: t.failed + u.failed,
      });
    }
    return [...by].map(([model, t]) => ({ model, ...t })).sort((a, b) => b.outputs - a.outputs);
  });
  const most = () => Math.max(1, ...rows().map((r) => r.outputs));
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
              { value: "7", label: <span class="whitespace-nowrap">7 Days</span> },
              { value: "30", label: <span class="whitespace-nowrap">30 Days</span> },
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
                  {r().outputs} results
                  {r().marked ? ` · ${Math.round((r().starred / r().marked) * 100)}% liked` : ""}
                  {r().failed ? ` · ${r().failed} failed` : ""}
                </span>
              </div>
              <div class="h-1.5 overflow-hidden rounded-full bg-default">
                <div
                  class="h-full origin-left rounded-full bg-foreground/70"
                  style={{ transform: `scaleX(${r().outputs / most()})` }}
                />
              </div>
            </div>
          )}
        </For>
      </Group>
    </>
  );
}

/** Cloud Credits: the shared daily quota and each provider's remaining credit. */
export function CloudCredits() {
  const quota = useCloudUsage();
  const credits = useTextCredits();
  return (
    <>
      <Group title="Cloud Generations">
        <Row label="Today" hint={resets(quota.data?.resetsAt ?? "")}>
          <span class="text-sm">
            {quota.data?.used} of {quota.data?.limit}
          </span>
        </Row>
      </Group>
      <Group title="Providers">
        <For each={sortedBy(credits.data?.providers, (p) => p.label)} keyed={(p) => p.label}>
          {(p) => (
            <Row label={p().label} hint={p().reason}>
              <span class="text-sm">
                {p()
                  .amounts?.map(
                    (a) =>
                      `${a.available.toLocaleString("en-AU", { style: "currency", currency: a.currency })} left`,
                  )
                  .join(", ")}
              </span>
              <Show when={p().dashboardUrl}>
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
        <For each={sortedBy(credits.data?.dashboards, (d) => d.label)} keyed={(d) => d.label}>
          {(d) => (
            <Row label={d().label} hint="Credit isn't reported here.">
              <Button
                as="a"
                size="sm"
                variant="secondary"
                href={d().url}
                target="_blank"
                rel="noreferrer"
              >
                Open
              </Button>
            </Row>
          )}
        </For>
      </Group>
    </>
  );
}
