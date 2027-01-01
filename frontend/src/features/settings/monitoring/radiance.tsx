// Radiance's part of Administration › Workers: its toolbar, cards, models and figures, live and over recent minutes.
import { ExternalLink, FileCode, RefreshCw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type {
  HttpapiRadianceHistoryCard,
  HttpapiRadianceHistoryModel,
} from "../../../api/types.gen";
import { collate } from "../../../lib/lists/sort";
import { long, whole } from "../../../lib/values/format";
import { noop } from "../../../queries/client/client";
import { useModelNameOrId } from "../../../queries/models/models";
import { ShowMenu, Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { EachOpening } from "../../../ui/layers/opening";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { Meter, METER_TONES } from "../../../ui/marks/progress";
import { Menu, MoreButton } from "../../../ui/menus/menu";
import { toast } from "../../../ui/notices/toast";
import { Group } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import { type Stat, StatTable, Stats } from "../../../ui/rows/stat-table";
import { useFleet, useReloadRadiance } from "../../library/files/fleet-queries";
import { RadianceConfigDialog } from "../../library/files/radiance-config";
import { cardFill, FillCue } from "./card-memory";
import { gib, wholeOver } from "./measures";
import type { useRadianceHistory } from "./queries";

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

/** What Radiance is doing with a model, where that says more than its state. */
const DOING: Record<string, string> = {
  filling: "Filling Host Memory",
  leaving: "Parking",
  restoring: "Restoring",
  unloading: "Unloading",
  yielding: "Making Room",
};

/** A model's state, or what Radiance is doing with it; one waiting for room only waits. */
const stateOf = (m: HttpapiRadianceHistoryModel) =>
  (m.state !== "waiting" && DOING[m.doing ?? ""]) || (STATES[m.state] ?? m.state);

const STATE_ORDER: Record<string, number> = {
  failed: 0,
  loading: 1,
  closing: 2,
  waiting: 3,
  resident: 4,
  parked: 5,
  cold: 6,
};

const GiB = 2 ** 30;
const fmtGib = (bytes: number | undefined) =>
  bytes && bytes > 0 ? (bytes / GiB).toFixed(1) : undefined;
const fmtSec = (s: number | undefined) =>
  s && s > 0 ? (s < 10 ? s.toFixed(1) : String(Math.round(s))) : undefined;

type History = ReturnType<typeof useRadianceHistory>;

/** Workers' toolbar: how far back the cards' graphs go, Radiance's own file and reload where Studio has them, and its dashboard. */
export function RadianceBar(props: { seconds: string; onSeconds: (seconds: string) => void }) {
  const fleet = useFleet();
  const reloadRadiance = useReloadRadiance();
  const [editingConfig, setEditingConfig] = createSignal(false);
  return (
    <>
      <Toolbar
        noun="Workers"
        start={
          <ShowMenu
            label="Window"
            value={props.seconds}
            options={WINDOWS}
            onChange={props.onSeconds}
          />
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
                  onSelect: () => setEditingConfig(true),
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
      <EachOpening of={editingConfig()} onClose={() => setEditingConfig(false)}>
        {(_, opening) => <RadianceConfigDialog {...opening} />}
      </EachOpening>
    </>
  );
}

/** Each graphics card's memory, load and recent graphs. */
export const Cards = (props: { history: History }) => (
  <For each={props.history.data?.live?.cards ?? []} keyed={(c) => c.card}>
    {(card) => <AcceleratorCard card={card()} columns={props.history.data?.columns ?? undefined} />}
  </For>
);

/** Every model Radiance serves: its state, memory, requests and loads. */
export function FleetModels(props: { history: History }) {
  const modelName = useModelNameOrId();
  const models = createMemo(() =>
    [...(props.history.data?.live?.models ?? [])].sort(
      (a, b) =>
        (STATE_ORDER[a.state] ?? 9) - (STATE_ORDER[b.state] ?? 9) ||
        collate(a.modelName || modelName(a.id), b.modelName || modelName(b.id)),
    ),
  );
  const rows = createMemo(() =>
    models().map((m: HttpapiRadianceHistoryModel) => ({
      key: m.id,
      name: m.modelName || modelName(m.id),
      flag: [stateOf(m), m.pinned ? "Pinned" : ""].filter(Boolean).join(" · "),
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
        ["Loads", wholeOver(m.loads), m.loads || undefined],
        ["Parks", wholeOver(m.parks), m.parks || undefined],
        ["Last Load", fmtSec(m.loadSeconds), m.loadSeconds || undefined, "s"],
      ] as Stat[],
    })),
  );
  return (
    <Show when={rows().length}>
      <Group collapsible title="Models" note={rows().length}>
        <StatTable nameLabel="Model" rows={rows()} />
      </Group>
    </Show>
  );
}

/** Radiance as a whole: its version, models, requests, memory and power, or why it says nothing. */
export function RadianceFigures(props: { history: History }) {
  const figures = createMemo((): Stat[] => {
    const f = props.history.data?.live;
    if (!f) return [];
    const list = f.models ?? [];
    const loaded = list.filter((m) => m.state === "resident").length;
    const parked = list.filter((m) => m.state === "parked").length;
    const failed = list.filter((m) => m.state === "failed").length;
    const active = list.reduce((sum, m) => sum + (m.inFlight ?? 0), 0);
    // A model that waits for memory without saying for how many requests is one.
    const waiting = list.reduce(
      (sum, m) => sum + (m.waiting || (m.state === "waiting" ? 1 : 0)),
      0,
    );
    const modelVram = list.reduce((sum, m) => sum + (m.vramBytes ?? 0), 0);
    const totalVram = (f.cards ?? []).reduce((sum, c) => sum + (c.vramBytes ?? 0), 0);
    const hostUsed = f.host?.heldBytes ?? list.reduce((sum, m) => sum + (m.hostBytes ?? 0), 0);
    const hostBudget = f.host?.budgetBytes ?? 0;
    const power = (f.cards ?? []).reduce((sum, c) => sum + (c.powerW ?? 0), 0);
    return [
      ["Version", f.version || undefined],
      ["Uptime", f.uptimeSeconds ? long(f.uptimeSeconds * 1000) : undefined],
      ["Models Loaded", list.length ? `${loaded} of ${list.length}` : undefined],
      ["Models Parked", wholeOver(parked)],
      ["Models Failed", wholeOver(failed)],
      ["Requests Running", wholeOver(active)],
      ["Requests Waiting", wholeOver(waiting)],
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
  const some = () => figures().some(([, v]) => v);
  return (
    <Group
      title="Radiance"
      note={
        props.history.data?.available && !props.history.data.historyAvailable
          ? "Live Snapshot Only"
          : undefined
      }
    >
      <Show
        when={!props.history.isError && props.history.data?.available}
        fallback={
          <Row
            label="Unavailable"
            hint={
              props.history.isError
                ? "Couldn't read Radiance's figures."
                : props.history.data?.error || "Radiance did not answer."
            }
          >
            <Button size="sm" variant="secondary" onClick={() => void props.history.refetch()}>
              Try Again
            </Button>
          </Row>
        }
      >
        <Show when={some()} fallback={<Empty compact>No Figures Yet</Empty>}>
          <div class="py-3">
            <Stats stats={figures()} />
          </div>
        </Show>
      </Show>
    </Group>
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
  const fill = () => cardFill(usedBytes(), c().vramBytes ?? 0);
  const note = () => {
    const card = c();
    if (card.vramBytes) {
      return (
        <>
          {gib(usedBytes() / GiB)} of {gib(card.vramBytes / GiB)}
          <FillCue {...fill()} />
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
        value: `${whole(Math.round(card.sclkMhz))} MHz`,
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
                  tone={fill().tone}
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
                    class={["h-full", METER_TONES[fill().tone]]}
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
