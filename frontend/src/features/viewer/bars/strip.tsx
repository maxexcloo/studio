import { useLocation } from "@solidjs/router";
import { useInfiniteQuery } from "@tanstack/solid-query";
import { CircleAlert, Columns2, GitBranch, Layers, LayoutGrid } from "lucide";
import { createEffect, createMemo, For, Show } from "solid-js";

import { mediaLabel, placeholderOf, thumbUrl } from "../../../api/media";
import type { StoreJob, StoreMedia } from "../../../api/types.gen";
import type { Kind } from "../../../app/gallery/gallery-state";
import { StripRow, StripThumb, THUMB } from "../../../app/viewer/strip-row";
import { comparisonAt, useOpenViewer, viewerScope } from "../../../app/viewer/viewer-link";
import { queries, queueStatuses } from "../../../data/cache/queries";
import { persisted } from "../../../lib/saved/persisted";
import { duration } from "../../../lib/values/format";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { useQueueJobs } from "../../../queries/jobs/jobs";
import { Button } from "../../../ui/buttons/button";
import { Spinner } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { Menu } from "../../../ui/menus/menu";
import { useVersions } from "../details/queries";
import { stripShown } from "../stage/layout";

type Source = "results" | "run" | "compare" | "versions";
const LABELS: Record<Source, string> = {
  results: "Results",
  compare: "Compare",
  run: "Run",
  versions: "Versions",
};
const ABOUT: Record<Source, string> = {
  results: "The list you opened this from.",
  run: "Everything its run made.",
  compare: "The sides of its comparison.",
  versions: "Its edits and upscales.",
};
const ICONS = { results: LayoutGrid, run: Layers, compare: Columns2, versions: GitBranch };
const [strip, saveStrip] = persisted("viewer-strip", {
  source: "results" as Source,
});

/**
 * Whether an item's comparison is on offer: it has one, the Compare plugin is on and the viewer isn't
 * over a comparison already, which shows its sides together itself.
 */
export function useCompared() {
  const me = useMe();
  const location = useLocation();
  return (m?: StoreMedia) =>
    !!m?.comparisonId &&
    hasPlugin(me, "compare") &&
    !comparisonAt(viewerScope(location.search)?.from);
}
/** Whether the viewer shows the item's comparison instead of its media. */
export function useComparing() {
  const compared = useCompared();
  return (m: StoreMedia) => compared(m) && strip.source === "compare";
}
export const showResults = () => saveStrip({ source: "results" });
export const showSides = () => saveStrip({ source: "compare" });
export const showVersions = () => saveStrip({ source: "versions" });

/** The item's whole run, newest first as the gallery lists it, read whether or not the gallery has loaded it. */
function useRun(item: () => StoreMedia, on = () => true, pageAll = on) {
  const run = useInfiniteQuery(() => {
    const m = item();
    return {
      ...queries.media({ kind: m.kind as Kind, set: String(m.setId ?? 0) }),
      enabled: !!m.setId && on(),
      select: (data: { pages: { items: StoreMedia[] | null }[] }) =>
        data.pages.flatMap((page) => page.items ?? []),
    };
  });
  createEffect(
    () => pageAll() && run.hasNextPage && !run.isFetchingNextPage && !run.isFetchNextPageError,
    (more) => void (more && run.fetchNextPage({ cancelRefetch: false })),
  );
  return () => (item().setId && on() && run.isSuccess ? run.data : [item()]);
}

/** "2 / 4" within the item's run while the strip shows it, else undefined; the run loads only then. */
export function useRunPosition(item: () => StoreMedia) {
  const run = useRun(item, () => stripShown() && strip.source === "run");
  return () => {
    const list = run();
    return list.length > 1
      ? `${list.findIndex((m) => m.id === item().id) + 1} / ${list.length}`
      : undefined;
  };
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
 * its versions (the choice is remembered at its right end, in the same tray), in one row that scrolls
 * sideways within itself. Versions list newest first, with runs still being made ahead of them and
 * branches indented. Thumbnails load lazily.
 */
export function Strip(props: {
  list: StoreMedia[];
  item: StoreMedia;
  onPick: (m: StoreMedia) => void;
  onRun: (j: StoreJob) => void;
}) {
  const openViewer = useOpenViewer();
  const compared = useCompared();
  const versions = useVersions(() => props.item.id);
  const run = useRun(
    () => props.item,
    () => true,
    () => strip.source === "run",
  );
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
  const runs = () => (jobs.isSuccess ? (jobs.data ?? []) : []);
  const lists = createMemo((): Record<Source, StoreMedia[]> => ({
    results: props.list,
    run: run(),
    compare: [],
    versions: [...all()].reverse(),
  }));
  const available = createMemo(() =>
    (Object.keys(LABELS) as Source[]).filter((k) =>
      k === "compare"
        ? compared(props.item)
        : k === "results"
          ? props.list.length > 1 || compared(props.item)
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
  const activeAt = createMemo(() => {
    const i = items().findIndex((m) => m.id === props.item.id);
    if (i < 0) return -1;
    return i + (source() === "versions" ? runs().length : 0);
  });
  return (
    <div
      class={[
        "pointer-events-auto flex max-w-3xl flex-wrap items-center gap-1",
        { "w-full": source() !== "compare" },
      ]}
      style={{ "--thumb": THUMB }}
    >
      <StripRow at={activeAt()} hidden={source() === "compare"} class="min-w-48 flex-1">
        <Show when={source() === "versions"}>
          <For each={runs()}>
            {(j) => (
              <button
                type="button"
                aria-label={j.status === "failed" ? "Failed Version" : "Version in Progress"}
                title={j.status === "failed" ? "Failed Version" : undefined}
                onClick={() => props.onRun(j)}
                class="grid aspect-square h-(--thumb) shrink-0 place-items-center rounded-sm bg-chrome text-on-media outline-none focus-visible:ring-2 focus-visible:ring-on-media"
              >
                <Show when={j.status === "failed"} fallback={<Spinner />}>
                  <Icon of={CircleAlert} class="text-danger" />
                </Show>
              </button>
            )}
          </For>
        </Show>
        <For each={items()}>
          {(m, i) => (
            <StripThumb
              href={openViewer.href(m)}
              onPick={() => props.onPick(m)}
              src={thumbUrl(m)}
              label={
                source() === "versions" ? `Show Version ${items().length - i()}` : mediaLabel(m)
              }
              active={m.id === props.item.id}
              video={m.kind === "video"}
              duration={m.width / m.height >= 1.2 ? duration(m.duration) : undefined}
              width={m.width}
              height={m.height}
              background={placeholderOf(m)}
              style={{
                "margin-top":
                  source() === "versions" ? `${Math.min(depth()(m), 3) * 4}px` : undefined,
                height:
                  source() === "versions" && depth()(m)
                    ? `calc(var(--thumb) - ${Math.min(depth()(m), 3) * 4}px)`
                    : undefined,
              }}
            />
          )}
        </For>
      </StripRow>
      <Show when={available().length > 1}>
        <Menu
          label="Show"
          placement="top-end"
          items={() =>
            available().map((value) => ({
              label: LABELS[value],
              description: ABOUT[value],
              checked: value === source(),
              onSelect: () => saveStrip({ source: value }),
            }))
          }
          trigger={(p) => (
            <Button
              {...p}
              variant="ghost"
              menu
              aria-label={`Show: ${LABELS[source()!]}`}
              label={LABELS[source()!]}
              size="sm"
              // Outlined over the media, with a light veil so it reads on a pale picture.
              class="w-auto! gap-0.5 px-2! ring-1 ring-on-media/40 ring-inset [--button-bg-hover:var(--color-scrim)] [--button-bg:var(--color-veil)] [--button-fg:var(--color-on-media)] [&>svg:last-child]:size-3.5!"
            >
              <Icon of={ICONS[source()!]} />
            </Button>
          )}
        />
      </Show>
    </div>
  );
}
