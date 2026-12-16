import { createEffect, createMemo, For, Show } from "solid-js";

import { mediaLabel, placeholderOf, thumbUrl } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { queueStatuses } from "../../data/core";
import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";
import { useQueueJobs } from "../../queries/jobs";
import { useVersions } from "../../queries/media";
import { Spinner } from "../../ui/empty";
import { Segmented } from "../../ui/segmented";

type Source = "results" | "run" | "compare" | "versions";
const LABELS: Record<Source, string> = {
  results: "Results",
  run: "Run",
  compare: "Compare",
  versions: "Versions",
};
const [strip, saveStrip] = persisted("viewer-strip", {
  source: "results" as Source,
});

/** Whether the viewer shows the item's comparison instead of its media. */
export const comparing = (m: StoreMedia) => !!m.comparisonId && strip.source === "compare";
export const showResults = () => saveStrip({ source: "results" });
export const showSides = () => saveStrip({ source: "compare" });
export const showVersions = () => saveStrip({ source: "versions" });

const runOf = (list: StoreMedia[], item: StoreMedia) =>
  item.setId ? list.filter((m) => m.setId === item.setId) : [item];

/** "2 / 4" within the item's run while the strip shows it, else undefined. */
export function runPosition(list: StoreMedia[], item: StoreMedia) {
  const run = runOf(list, item);
  return strip.source === "run" && run.length > 1
    ? `${run.findIndex((m) => m.id === item.id) + 1} / ${run.length}`
    : undefined;
}

/** Each version's generations from the original, marked only where the tree branches. */
function depths(versions: StoreMedia[]) {
  const byId = new Map(versions.map((v) => [v.id, v]));
  const depth = (v: StoreMedia): number =>
    v.parentId && byId.has(v.parentId) ? 1 + depth(byId.get(v.parentId)!) : 0;
  const parents = versions.flatMap((v) => (v.parentId ? [v.parentId] : []));
  const branched = new Set(parents).size < parents.length;
  return (v: StoreMedia) => (branched ? depth(v) : 0);
}

/**
 * The thumbnail strip centred on the current item, over the viewer's results, the item's run or
 * its versions (the choice is remembered beside it, in the same tray), in one row that scrolls
 * sideways within itself. Versions list newest first, with runs still being made ahead of them and
 * branches indented. Thumbnails load lazily.
 */
export function Strip(props: {
  list: StoreMedia[];
  item: StoreMedia;
  onPick: (m: StoreMedia) => void;
  onRun: (j: StoreJob) => void;
}) {
  let el!: HTMLDivElement;
  // Only an end with more past it fades.
  const edges = (d: HTMLElement) => {
    d.style.setProperty("--fade-start", d.scrollLeft > 1 ? "" : "0px");
    d.style.setProperty(
      "--fade-end",
      d.scrollLeft + d.clientWidth < d.scrollWidth - 1 ? "" : "0px",
    );
  };
  const versions = useVersions(() => props.item.id);
  const all = createMemo(() =>
    versions.isSuccess ? (versions.data ?? [props.item]) : [props.item],
  );
  const jobs = useQueueJobs((list) => {
    const members = new Set(all().map((m) => m.id));
    return list.filter(
      (j) =>
        j.parentId !== undefined && members.has(j.parentId) && queueStatuses.includes(j.status),
    );
  });
  const runs = () => (jobs.isSuccess ? jobs.data : []);
  const lists = createMemo((): Record<Source, StoreMedia[]> => ({
    results: props.list,
    run: runOf(props.list, props.item),
    compare: [],
    versions: [...all()].reverse(),
  }));
  const available = createMemo(() =>
    (Object.keys(LABELS) as Source[]).filter((k) =>
      k === "compare"
        ? !!props.item.comparisonId
        : k === "results"
          ? props.list.length > 1 || !!props.item.comparisonId
          : lists()[k].length + (k === "versions" ? runs().length : 0) > 1,
    ),
  );
  const source = createMemo(() =>
    available().includes(strip.source) ? strip.source : available()[0],
  );
  const items = createMemo(() =>
    source() && source() !== "compare" ? lists()[source()!] : props.list,
  );
  const depth = createMemo(() => depths(all()));
  createEffect(
    () => items().findIndex((m) => m.id === props.item.id),
    (i) => {
      const runsShown = source() === "versions" ? runs().length : 0;
      const thumb = el.children[i + runsShown] as HTMLElement | undefined;
      thumb?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
      // Focus left on the thumbnail paged from would ring it beside the current one.
      if (el.contains(document.activeElement)) thumb?.focus({ preventScroll: true });
    },
  );
  return (
    <div
      class={[
        "pointer-events-auto flex max-w-3xl flex-wrap items-center gap-1 nest-bar border border-white/10 bg-chrome",
        { "w-full": source() !== "compare" },
      ]}
      // Slimmer on phones, where it shows whenever the bars do.
      style={{ "--thumb": desktop() ? "3.25rem" : "2.5rem" }}
    >
      <Show when={available().length > 1}>
        {/* A click leaves focus on the radio, which would take the arrow keys from paging. */}
        <div
          class="shrink-0"
          onPointerUp={() =>
            requestAnimationFrame(() => (document.activeElement as HTMLElement)?.blur())
          }
        >
          <Segmented<Source>
            label="Show"
            class="bg-chrome"
            value={source()!}
            onChange={(s) => saveStrip({ source: s })}
            options={available().map((value) => ({
              value,
              label: LABELS[value],
            }))}
          />
        </div>
      </Show>
      <div
        ref={(d) => {
          el = d;
          new ResizeObserver(() => edges(d)).observe(d);
        }}
        onScroll={(e) => edges(e.currentTarget)}
        data-strip
        class={[
          "fade-x flex min-w-48 flex-1 gap-1 overflow-x-auto overscroll-x-contain px-1 py-0.5 [scrollbar-width:none]",
          { hidden: source() === "compare" },
        ]}
      >
        <Show when={source() === "versions"}>
          <For each={runs()}>
            {(j) => (
              <button
                type="button"
                aria-label="Version in Progress"
                onClick={() => props.onRun(j)}
                class="grid aspect-square h-(--thumb) shrink-0 place-items-center rounded-sm bg-white/10 text-white outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Spinner />
              </button>
            )}
          </For>
        </Show>
        <For each={items()}>
          {(m, i) => (
            <button
              type="button"
              aria-label={
                source() === "versions" ? `Show Version ${items().length - i()}` : mediaLabel(m)
              }
              aria-current={m.id === props.item.id ? "true" : undefined}
              onClick={() => props.onPick(m)}
              class={[
                "h-(--thumb) shrink-0 overflow-hidden rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-white",
                { "ring-2 ring-white": m.id === props.item.id },
              ]}
              style={{
                background: placeholderOf(m),
                "aspect-ratio": `${Math.min(1.8, Math.max(0.55, m.width / m.height || 1))}`,
                "margin-top":
                  source() === "versions" ? `${Math.min(depth()(m), 3) * 4}px` : undefined,
                height:
                  source() === "versions" && depth()(m)
                    ? `calc(var(--thumb) - ${Math.min(depth()(m), 3) * 4}px)`
                    : undefined,
              }}
            >
              <img
                src={thumbUrl(m)}
                alt=""
                loading="lazy"
                decoding="async"
                class={["size-full object-cover", { "opacity-60": m.id !== props.item.id }]}
              />
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
