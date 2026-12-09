import { createMemo, createSignal, For, Show } from "solid-js";

import {
  useAdmin,
  useInterfaceUsage,
  useInterfaceUsageChange,
  useTextCredits,
  useUsage,
} from "../../../queries/admin";
import { modelName, useCloudUsage, useModels } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { Segmented } from "../../../ui/segmented";
import { Select } from "../../../ui/select";
import { SwitchRow } from "../../../ui/switch";
import { Group, Row } from "../form";

/** Usage: results by model over a period, and which interface actions people use. */
export default function Usage() {
  const [days, setDays] = createSignal("30");
  const [owner, setOwner] = createSignal("");
  const admin = useAdmin();
  const usage = useUsage(() => Number(days()), owner);
  const models = useModels();
  const ui = useInterfaceUsage();
  const change = useInterfaceUsageChange();
  const rows = createMemo(() => {
    const by = new Map<string, { outputs: number; liked: number; rated: number; failed: number }>();
    for (const u of usage.data ?? []) {
      const t = by.get(u.model) ?? { outputs: 0, liked: 0, rated: 0, failed: 0 };
      by.set(u.model, {
        outputs: t.outputs + u.outputs,
        liked: t.liked + u.liked,
        rated: t.rated + u.rated,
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
        <Row label="Account">
          <Select
            class="w-44"
            label="Account"
            value={owner()}
            options={[
              { value: "", label: "Everyone" },
              ...(admin.data?.accounts ?? []).map((a) => ({ value: String(a.id), label: a.name })),
            ]}
            onChange={setOwner}
          />
        </Row>
        <For
          each={rows()}
          fallback={<p class="py-4 text-sm text-muted">No results in this period.</p>}
        >
          {(r) => (
            <div class="space-y-1.5 py-3">
              <div class="flex justify-between gap-3 text-sm">
                <span class="truncate">{modelName(models.data, r.model)}</span>
                <span class="text-muted tabular-nums">
                  {r.outputs} results
                  {r.rated ? ` · ${Math.round((r.liked / r.rated) * 100)}% liked` : ""}
                  {r.failed ? ` · ${r.failed} failed` : ""}
                </span>
              </div>
              <div class="h-1.5 overflow-hidden rounded-full bg-default">
                <div
                  class="h-full origin-left rounded-full bg-foreground/70"
                  style={{ transform: `scaleX(${r.outputs / most()})` }}
                />
              </div>
            </div>
          )}
        </For>
      </Group>
      <Show when={ui.data}>
        {(u) => (
          <Group
            title="Interface Usage"
            hint={`Counts of what people do, kept for ${u().days} days. No prompts or images.`}
            action={
              <Button size="sm" variant="tertiary" onClick={() => change.mutate(undefined)}>
                Clear
              </Button>
            }
          >
            <SwitchRow label="Collect" checked={u().enabled} onChange={(on) => change.mutate(on)} />
            <For
              each={u().totals}
              fallback={<p class="py-4 text-sm text-muted">Nothing collected yet.</p>}
            >
              {(t) => (
                <Row label={t.action} hint={t.surface}>
                  <span class="text-sm text-muted tabular-nums">{t.count}</span>
                </Row>
              )}
            </For>
          </Group>
        )}
      </Show>
    </>
  );
}

/** Cloud Credits: the shared daily quota and each provider's remaining credit. */
export function CloudCredits() {
  const quota = useCloudUsage();
  const credits = useTextCredits();
  const hours = () =>
    Math.max(0, Math.round((Date.parse(quota.data?.resetsAt ?? "") - Date.now()) / 3_600_000));
  return (
    <>
      <Group title="Cloud Generations">
        <Row label="Today" hint={`Resets in ${hours()} h`}>
          <span class="text-sm tabular-nums">
            {quota.data?.used} of {quota.data?.limit}
          </span>
        </Row>
      </Group>
      <Group title="Providers">
        <For each={credits.data?.providers}>
          {(p) => (
            <Row label={p.label} hint={p.reason}>
              <span class="text-sm tabular-nums">
                {p.amounts
                  ?.map(
                    (a) =>
                      `${a.available.toLocaleString("en-AU", { style: "currency", currency: a.currency })} left`,
                  )
                  .join(", ")}
              </span>
              <Show when={p.dashboardUrl}>
                {(url) => (
                  <a
                    class="button button--sm button--secondary"
                    href={url()}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open
                  </a>
                )}
              </Show>
            </Row>
          )}
        </For>
        <For each={credits.data?.dashboards}>
          {(d) => (
            <Row label={d.label} hint="Credit isn't reported here.">
              <a
                class="button button--sm button--secondary"
                href={d.url}
                target="_blank"
                rel="noreferrer"
              >
                Open
              </a>
            </Row>
          )}
        </For>
      </Group>
    </>
  );
}
