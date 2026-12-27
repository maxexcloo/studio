import { Activity, ExternalLink, FileCode, RefreshCw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type {
  HttpapiRadianceHistoryCard,
  HttpapiRadianceHistoryModel,
} from "../../../api/types.gen";
import { long } from "../../../lib/format";
import { collate } from "../../../lib/sort";
import { useRadianceHistory } from "../../../queries/admin";
import { noop } from "../../../queries/client";
import { useFleet, useReloadRadiance } from "../../../queries/fleet";
import { useModelNameOrId } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { Empty, LoadingState } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Menu, MoreButton } from "../../../ui/menu";
import { Meter } from "../../../ui/progress";
import { ShowMenu } from "../../../ui/show-menu";
import { type Stat, StatTable, Stats } from "../../../ui/stat-table";
import { toast } from "../../../ui/toast";
import { Toolbar } from "../../../ui/toolbar";
import { RadianceConfigDialog } from "../../library/radiance-config";
import { gib } from "./measures";

const WINDOWS = [
  { value: "300", label: "5 Minutes" },
  { value: "900", label: "15 Minutes" },
  { value: "3600", label: "1 Hour" },
];

const STATES: Record<string, string> = {
  resident: "Loaded",
  loading: "Loading",
  closing: "Closing",
  parked: "Parked",
  waiting: "Waiting",
  failed: "Failed",
  cold: "Cold",
};

const STATE_ORDER: Record<string, number> = {
  failed: 0,
  loading: 1,
  closing: 2,
  waiting: 3,
  resident: 4,
  parked: 5,
  cold: 6,
};

const BAR_TONES = {
  default: "bg-foreground/70",
  warning: "bg-warning",
  danger: "bg-danger",
} as const;

const GiB = 2 ** 30;
const fmtGib = (bytes: number | undefined) =>
  bytes && bytes > 0 ? (bytes / GiB).toFixed(1) : undefined;
const fmtInt = (n: number | undefined) => (n && n > 0 ? n.toLocaleString("en-AU") : undefined);
const fmtSec = (s: number | undefined) =>
  s && s > 0 ? (s < 10 ? s.toFixed(1) : String(Math.round(s))) : undefined;

/** Radiance: live fleet telemetry and recent /history trends for accelerators and models. */
export default function Radiance() {
  const [windowSeconds, setWindowSeconds] = createSignal("300");
  const history = useRadianceHistory(() => Number(windowSeconds()));
  const modelName = useModelNameOrId();
  const fleet = useFleet();
  const reloadRadiance = useReloadRadiance();
  const [editingConfig, setEditingConfig] = createSignal(false);
  const [configRun, setConfigRun] = createSignal(0);

  const live = () => history.data?.live;
  const cards = () => live()?.cards ?? [];
  const models = createMemo(() =>
    [...(live()?.models ?? [])].sort(
      (a, b) =>
        (STATE_ORDER[a.state] ?? 9) - (STATE_ORDER[b.state] ?? 9) ||
        collate(a.modelName || modelName(a.id), b.modelName || modelName(b.id)),
    ),
  );
  const overviewStats = createMemo((): Stat[] => {
    const f = live();
    if (!f) return [];
    const list = f.models ?? [];
    const loaded = list.filter((m) => m.state === "resident").length;
    const parked = list.filter((m) => m.state === "parked").length;
    const failed = list.filter((m) => m.state === "failed").length;
    const active = list.reduce((sum, m) => sum + (m.inFlight ?? 0), 0);
    const waiting = list.reduce((sum, m) => sum + (m.waiting ?? 0), 0);
    const modelVram = list.reduce((sum, m) => sum + (m.vramBytes ?? 0), 0);
    const totalVram = (f.cards ?? []).reduce((sum, c) => sum + (c.vramBytes ?? 0), 0);
    const hostUsed = f.host?.heldBytes ?? list.reduce((sum, m) => sum + (m.hostBytes ?? 0), 0);
    const hostBudget = f.host?.budgetBytes ?? 0;
    const power = (f.cards ?? []).reduce((sum, c) => sum + (c.powerW ?? 0), 0);
    return [
      ["Version", f.version || undefined],
      ["Uptime", f.uptimeSeconds ? long(f.uptimeSeconds * 1000) : undefined],
      ["Models Loaded", list.length ? `${loaded} of ${list.length}` : undefined],
      ["Models Parked", fmtInt(parked)],
      ["Models Failed", fmtInt(failed)],
      ["Requests Running", fmtInt(active)],
      ["Requests Waiting", fmtInt(waiting)],
      [
        "Model VRAM",
        modelVram > 0
          ? totalVram > 0
            ? `${gib(modelVram / GiB)} of ${gib(totalVram / GiB)}`
            : gib(modelVram / GiB)
          : undefined,
      ],
      [
        "Host Memory",
        hostUsed > 0
          ? hostBudget > 0
            ? `${gib(hostUsed / GiB)} of ${gib(hostBudget / GiB)}`
            : gib(hostUsed / GiB)
          : undefined,
      ],
      ["Power", power > 0 ? `${Math.round(power)} W` : undefined],
    ];
  });

  const modelRows = createMemo(() =>
    models().map((m: HttpapiRadianceHistoryModel) => ({
      key: m.id,
      name: m.modelName || modelName(m.id),
      flag: [STATES[m.state] ?? m.state, m.pinned ? "Pinned" : ""].filter(Boolean).join(" · "),
      stats: [
        ["VRAM", fmtGib(m.vramBytes), m.vramBytes || undefined, "GiB"],
        ["Host", fmtGib(m.hostBytes), m.hostBytes || undefined, "GiB"],
        [
          "Active",
          m.inFlight || m.waiting
            ? m.waiting
              ? `${m.inFlight ?? 0} (+${m.waiting})`
              : String(m.inFlight)
            : undefined,
          (m.inFlight ?? 0) + (m.waiting ?? 0) || undefined,
        ],
        ["Loads", fmtInt(m.loads), m.loads || undefined],
        ["Parks", fmtInt(m.parks), m.parks || undefined],
        ["Last Load", fmtSec(m.loadSeconds), m.loadSeconds || undefined, "s"],
      ] as Stat[],
    })),
  );

  return (
    <>
      <Toolbar
        noun="Radiance"
        start={
          <>
            <h2 class="mr-2 hidden text-lg font-medium md:block">Radiance</h2>
            <ShowMenu
              label="Window"
              value={windowSeconds()}
              options={WINDOWS}
              onChange={setWindowSeconds}
            />
          </>
        }
        tools={
          <Button
            variant="ghost"
            label="Refresh"
            pending={history.isFetching && !history.isPending}
            onClick={() => void history.refetch()}
          >
            <Icon of={RefreshCw} />
          </Button>
        }
        imports={
          <Show when={fleet()?.version}>
            <Menu
              label="More"
              placement="bottom-end"
              items={[
                {
                  label: "Edit radiance.yaml…",
                  icon: <Icon of={FileCode} />,
                  onSelect: () => {
                    setConfigRun((n) => n + 1);
                    setEditingConfig(true);
                  },
                },
                {
                  label: "Reload Radiance",
                  description: "Re-reads radiance.yaml now.",
                  icon: <Icon of={RefreshCw} />,
                  disabled: reloadRadiance.isPending,
                  onSelect: () =>
                    void reloadRadiance
                      .mutate()
                      .then(() => void toast.success("Radiance reloaded."), noop),
                },
              ]}
              trigger={(p) => <MoreButton {...p} />}
            />
          </Show>
        }
        primary={
          <Button
            as="a"
            size="sm"
            variant="secondary"
            href="/admin/radiance/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Dashboard
            <Icon of={ExternalLink} class="size-3.5 opacity-70" />
          </Button>
        }
      />
      <Show when={!history.isPending} fallback={<LoadingState label="Loading Radiance" />}>
        <Show
          when={!history.isError && history.data?.available}
          fallback={
            <Empty
              icon={Activity}
              hint={
                history.isError
                  ? "Couldn't read Radiance telemetry."
                  : history.data?.error || "Radiance did not answer."
              }
              action={
                <Button variant="secondary" onClick={() => void history.refetch()}>
                  Try Again
                </Button>
              }
            >
              Radiance Unavailable
            </Empty>
          }
        >
          <Show
            when={overviewStats().some(([, v]) => v) || cards().length || modelRows().length}
            fallback={
              <Empty icon={Activity} hint="Live telemetry for accelerators and models shows here.">
                No Telemetry Yet
              </Empty>
            }
          >
            <div class="space-y-4">
              <Show when={overviewStats().some(([, v]) => v)}>
                <Group
                  title="Overview"
                  note={
                    history.data && !history.data.historyAvailable
                      ? "Live Snapshot Only"
                      : undefined
                  }
                >
                  <div class="py-3">
                    <Stats stats={overviewStats()} />
                  </div>
                </Group>
              </Show>
              <For each={cards()} keyed={(c) => c.card}>
                {(card) => (
                  <AcceleratorCard card={card()} columns={history.data?.columns ?? undefined} />
                )}
              </For>
              <Show when={modelRows().length}>
                <Group collapsible title="Models" note={modelRows().length}>
                  <StatTable nameLabel="Model" rows={modelRows()} />
                </Group>
              </Show>
            </div>
          </Show>
        </Show>
      </Show>
      <Show when={configRun()} keyed>
        {(_run) => (
          <RadianceConfigDialog open={editingConfig()} onClose={() => setEditingConfig(false)} />
        )}
      </Show>
    </>
  );
}

type GaugeSpec = {
  key: string;
  label: string;
  value: string;
  series?: (number | null)[] | null;
  max?: number;
};

function AcceleratorCard(props: {
  card: HttpapiRadianceHistoryCard;
  columns?: Record<string, (number | null)[] | null>;
}) {
  const c = () => props.card;
  const col = (name: string) => props.columns?.[`${name}${c().card}`];
  const usedBytes = () => {
    const card = c();
    if (card.usedBytes !== undefined && card.usedBytes > 0) return card.usedBytes;
    if (card.vramBytes && card.freeBytes !== undefined) {
      return Math.max(0, card.vramBytes - card.freeBytes);
    }
    return 0;
  };
  const usedPct = () => {
    const total = c().vramBytes ?? 0;
    return total > 0 ? Math.min(100, Math.round((usedBytes() / total) * 100)) : 0;
  };
  const tone = () => {
    const total = c().vramBytes ?? 0;
    if (total > 0 && usedPct() >= 95) return "danger" as const;
    if (total > 0 && usedPct() >= 85) return "warning" as const;
    return "default" as const;
  };
  const cue = () => {
    const total = c().vramBytes ?? 0;
    if (total > 0 && usedPct() >= 95) return "Full";
    if (total > 0 && usedPct() >= 85) return "Tight";
    return "";
  };
  const note = () => {
    const card = c();
    if (card.vramBytes) {
      return (
        <>
          {gib(usedBytes() / GiB)} of {gib(card.vramBytes / GiB)}
          <Show when={cue()}>
            {(label) => (
              <span class={tone() === "danger" ? " text-danger" : " text-warning"}>
                {" "}
                · {label()}
              </span>
            )}
          </Show>
        </>
      );
    }
    if (card.freeBytes !== undefined) {
      return `${gib(card.freeBytes / GiB)} Free`;
    }
    return undefined;
  };
  const radiancePct = () => {
    const total = c().vramBytes ?? 0;
    if (!total) return 0;
    const proc = Math.min(c().processBytes ?? usedBytes(), total);
    return Math.max(0, Math.min(100, (proc / total) * 100));
  };
  const otherPct = () => {
    const total = c().vramBytes ?? 0;
    if (!total) return 0;
    const used = Math.min(usedBytes(), total);
    const proc = Math.min(c().processBytes ?? used, used);
    return Math.max(0, Math.min(100 - radiancePct(), ((used - proc) / total) * 100));
  };
  const gauges = createMemo((): GaugeSpec[] => {
    const card = c();
    const list: GaugeSpec[] = [];
    if (card.busy !== undefined) {
      list.push({
        key: "busy",
        label: "Busy",
        value: `${Math.round(card.busy * 100)}%`,
        series: col("busy"),
        max: 1,
      });
    }
    if (card.powerW !== undefined) {
      list.push({
        key: "power",
        label: "Power",
        value: `${Math.round(card.powerW)} W`,
        series: col("power"),
      });
    }
    if (card.tempC !== undefined) {
      list.push({
        key: "temp",
        label: "Temperature",
        value: `${Math.round(card.tempC)} °C`,
        series: col("temp"),
      });
    }
    if (card.memBusy !== undefined) {
      list.push({
        key: "memb",
        label: "Memory Busy",
        value: `${Math.round(card.memBusy * 100)}%`,
        series: col("memb"),
        max: 1,
      });
    }
    if (card.tempMemC !== undefined) {
      list.push({
        key: "tmem",
        label: "Memory Temperature",
        value: `${Math.round(card.tempMemC)} °C`,
        series: col("tmem"),
      });
    }
    if (card.fanPct !== undefined) {
      list.push({
        key: "fan",
        label: "Fan",
        value: `${Math.round(card.fanPct)}%`,
        series: col("fan"),
        max: 100,
      });
    }
    if (card.sclkMhz !== undefined) {
      list.push({
        key: "sclk",
        label: "Clock",
        value: `${Math.round(card.sclkMhz).toLocaleString("en-AU")} MHz`,
        series: col("sclk"),
      });
    }
    return list;
  });

  const title = () => (c().name ? `Card ${c().card} · ${c().name}` : `Card ${c().card}`);
  return (
    <Group title={title()} note={note()}>
      <div class="space-y-3 py-3">
        <Show when={(c().vramBytes ?? 0) > 0}>
          <div class="space-y-1">
            <Show
              when={otherPct() > 0}
              fallback={
                <Meter
                  label={`Card ${c().card} Memory Used`}
                  value={usedBytes()}
                  max={c().vramBytes!}
                  tone={tone()}
                />
              }
            >
              <div
                role="meter"
                aria-label={`Card ${c().card} Memory Used`}
                aria-valuemin={0}
                aria-valuemax={c().vramBytes!}
                aria-valuenow={usedBytes()}
                class="flex h-1.5 w-full overflow-hidden rounded-full bg-default"
              >
                <Show when={radiancePct() > 0}>
                  <div
                    class={["h-full", BAR_TONES[tone()]]}
                    style={{ width: `${radiancePct()}%` }}
                  />
                </Show>
                <div class="h-full bg-muted/40" style={{ width: `${otherPct()}%` }} />
              </div>
            </Show>
            <Show when={(c().processBytes ?? 0) > 0}>
              <div class="flex flex-wrap gap-x-4 text-xs text-muted tabular-nums">
                <span>Radiance {gib((c().processBytes ?? 0) / GiB)}</span>
                <Show when={usedBytes() > (c().processBytes ?? 0)}>
                  <span>Other {gib((usedBytes() - (c().processBytes ?? 0)) / GiB)}</span>
                </Show>
              </div>
            </Show>
          </div>
        </Show>
        <Show when={gauges().length}>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <For each={gauges()} keyed={(g) => g.key}>
              {(g) => <MetricGauge gauge={g()} />}
            </For>
          </div>
        </Show>
      </div>
    </Group>
  );
}

function MetricGauge(props: { gauge: GaugeSpec }) {
  const path = createMemo(() => {
    const pts = props.gauge.series;
    if (!pts || pts.length < 2) return "";
    const vals = pts.filter((v): v is number => v !== null && Number.isFinite(v));
    if (vals.length < 2) return "";
    const maxVal = props.gauge.max ?? Math.max(1, ...vals) * 1.05;
    const minVal = props.gauge.max !== undefined ? 0 : Math.min(...vals, maxVal) * 0.9;
    const span = Math.max(1e-9, maxVal - minVal);
    const last = pts.length - 1;
    let d = "";
    let open = false;
    for (let i = 0; i < pts.length; i++) {
      const v = pts[i];
      if (v === null || !Number.isFinite(v)) {
        open = false;
        continue;
      }
      const x = ((100 * i) / last).toFixed(2);
      const y = (27 - (24 * (Math.min(v, maxVal) - minVal)) / span).toFixed(2);
      d += `${open ? "L" : "M"}${x} ${y}`;
      open = true;
    }
    return d;
  });
  return (
    <div class="flex items-center gap-3 rounded-md bg-default/50 px-3 py-2">
      <div class="min-w-0">
        <div class="truncate text-xs text-muted">{props.gauge.label}</div>
        <div class="text-base font-medium whitespace-nowrap tabular-nums">{props.gauge.value}</div>
      </div>
      <Show when={path()}>
        {(d) => (
          <svg
            viewBox="0 0 100 30"
            preserveAspectRatio="none"
            aria-hidden="true"
            class="h-8 min-w-0 flex-1 text-accent"
          >
            <path
              d={d()}
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linejoin="round"
              vector-effect="non-scaling-stroke"
            />
          </svg>
        )}
      </Show>
    </div>
  );
}
