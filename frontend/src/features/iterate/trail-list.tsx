import { useNavigate } from "@solidjs/router";
import { Images, Link, Pencil, Pin, PinOff, Plus, SquareCheck, Trash2 } from "lucide";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { TABS } from "../../app/pages";
import { newTrailPath, trail, trailPath } from "../../app/trails";
import { useDismiss } from "../../lib/history/back";
import { collate } from "../../lib/lists/sort";
import { ticked } from "../../lib/lists/ticked";
import { persisted } from "../../lib/saved/persisted";
import { ago, count } from "../../lib/values/format";
import { queryClient } from "../../queries/client";
import { useModelNameOrId, useModels } from "../../queries/models";
import { usePinRun, useRenameRun } from "../../queries/runs";
import { SelectionBar, Tick } from "../../ui/bars/selection-bar";
import { Button } from "../../ui/buttons/button";
import { askText } from "../../ui/dialogs/dialogs";
import { SearchField } from "../../ui/fields/text-field";
import { FilterFacets, ModelChoices } from "../../ui/filters/filter-facets";
import { FilterPopup } from "../../ui/filters/filter-popup";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { ContextMenu } from "../../ui/menus/context-menu";
import { type MenuItem, newTab } from "../../ui/menus/menu";
import { SortMenu } from "../../ui/menus/sort-menu";
import { copy } from "../../ui/notices/clipboard";
import { SidebarList } from "../../ui/pages/sidebar";
import { RecordRow } from "../../ui/rows/group";
import { pending } from "../composer/prompt/trail";
import { useDiscard } from "./discard";
import type { Trail } from "./steps";

/** The trails ticked in the list, by ref. */
const { selecting, setSelecting, selected, setSelected, exitSelecting, toggleSelected } = ticked();

/** How many trails show at first, and how many more each Load More adds. */
const SCREENFUL = 50;

const SORTS = [
  [
    { value: "", label: "Recently Active" },
    { value: "activeReverse", label: "Least Recently Active" },
  ],
  [
    { value: "steps", label: "Most Steps" },
    { value: "stepsReverse", label: "Fewest Steps" },
  ],
  [
    { value: "name", label: "Name A–Z" },
    { value: "nameReverse", label: "Name Z–A" },
  ],
  [
    { value: "newest", label: "Newest First" },
    { value: "oldest", label: "Oldest First" },
  ],
];
/** When a trail started, by its first step's set; one still making its first step is newest. */
const started = (t: Trail) => t.first ?? Number.MAX_SAFE_INTEGER;
/** Each sort's order, after the list's own latest change first. */
const ORDERS: Record<string, (a: Trail, b: Trail) => number> = {
  newest: (a, b) => started(b) - started(a),
  oldest: (a, b) => started(a) - started(b),
  activeReverse: (a, b) => a.latest - b.latest,
  steps: (a, b) => b.steps - a.steps,
  stepsReverse: (a, b) => a.steps - b.steps,
  name: (a, b) => collate(a.name, b.name),
  nameReverse: (a, b) => collate(b.name, a.name),
};
const NO_FILTERS = { videos: false, pinned: false, model: "" };
const [shown, setShown] = persisted("iterate-list", { sort: "", ...NO_FILTERS });

/** Opens a trail's address; one opened from the list goes back to it. */
export function useOpenTrail() {
  const navigate = useNavigate();
  return (path: string) =>
    navigate(path, {
      scroll: false,
      state: location.pathname === "/iterate" ? { fromIterates: true } : undefined,
    });
}

/**
 * A trail's menu, shared by its row (which adds Select at the top and Pin) and the open trail's
 * header, ordered as Chat's: Select, organising, its link, the gallery, then Delete. All but Select and Delete
 * wait for the trail's first result; Delete waits for a step being written, which can't be stopped
 * before it has a job.
 */
export function useTrailMenu() {
  const navigate = useNavigate();
  const rename = useRenameRun();
  const pin = usePinRun();
  const discard = useDiscard();
  return (t: Trail, row = false): MenuItem[] => [
    ...(row
      ? [
          {
            label: "Select",
            icon: <Icon of={SquareCheck} />,
            onSelect: () => {
              setSelected(new Set([t.ref]));
              setSelecting(true);
            },
          },
        ]
      : []),
    ...(row ? newTab(trailPath(t.ref)) : []),
    ...(row
      ? [
          {
            label: t.pinned ? "Unpin" : "Pin",
            slot: "Pin",
            divider: true,
            icon: <Icon of={t.pinned ? PinOff : Pin} />,
            disabled: !t.first,
            onSelect: () => pin.mutate({ id: t.first!, pinned: !t.pinned }),
          },
        ]
      : []),
    {
      label: "Rename…",
      icon: <Icon of={Pencil} />,
      disabled: !t.first,
      onSelect: () =>
        askText({
          title: "Rename Session",
          label: "Title",
          action: "Rename",
          initial: t.name,
          run: (title) => rename.mutate({ id: t.first!, title }),
        }),
    },
    {
      label: "Copy Session Link",
      divider: true,
      icon: <Icon of={Link} />,
      disabled: !t.first,
      onSelect: () => void copy(`${location.origin}${trailPath(t.ref)}`),
    },
    {
      label: "Show in Gallery",
      divider: true,
      icon: <Icon of={Images} />,
      disabled: !t.first,
      onSelect: () => navigate(`/images?origin-ref=${t.ref}&title=${encodeURIComponent(t.name)}`),
    },
    {
      label: "Delete",
      icon: <Icon of={Trash2} />,
      danger: true,
      divider: true,
      disabled: writing(t.ref),
      onSelect: () => discard.trail(t),
    },
  ];
}

/** Whether a trail has a step still being written, which has no job to stop yet. */
const writing = (ref: string) => pending().some((p) => p.trail === ref && !p.jobs.length);

/** New Session, beside the list's search and, on phones, in the open session's header. */
export function NewTrail(props: { class?: string }) {
  const open = useOpenTrail();
  return (
    <Button
      variant="ghost"
      label="New Session"
      class={props.class}
      onClick={() => open(newTrailPath())}
    >
      <Icon of={Plus} />
    </Button>
  );
}

/**
 * The account's trails by their pictures, pinned ones first and then in the chosen sort, searchable
 * over every step's prompt and filtered by what their steps hold.
 */
export function TrailList(props: { trails: Trail[]; loading: boolean }) {
  useDismiss(selecting, exitSelecting);
  onCleanup(exitSelecting);
  const menu = useTrailMenu();
  const open = useOpenTrail();
  const discard = useDiscard();
  const [q, setQ] = createSignal("");
  const [limit, setLimit] = createSignal(SCREENFUL);
  const [menuFor, setMenuFor] = createSignal<string>();
  const models = useModels(),
    modelName = useModelNameOrId();
  const filters = () => +shown.videos + +shown.pinned + +!!shown.model;
  const matches = createMemo(() => {
    const words = q().trim().toLowerCase();
    const found = props.trails.filter(
      (t) =>
        (!words || t.text.includes(words)) &&
        (!shown.videos || t.videos) &&
        (!shown.pinned || t.pinned) &&
        (!shown.model || t.models.includes(shown.model)),
    );
    const order = ORDERS[shown.sort];
    if (order) found.sort(order);
    return [...found.filter((t) => t.pinned), ...found.filter((t) => !t.pinned)];
  });
  const modelChoices = () =>
    [...new Set(props.trails.flatMap((t) => t.models))].map((id) => {
      const m = models.data?.find((m) => m.id === id);
      return {
        id,
        name: modelName(id),
        family: id.startsWith("cloud/") ? "Cloud" : (m?.familyName ?? "Other"),
        caps: m?.capabilities,
      };
    });
  const showModels = () => modelChoices().length > 1 || !!shown.model;
  const toggleFacets = () => [
    ...((props.trails.some((t) => t.pinned) && props.trails.some((t) => !t.pinned)) || shown.pinned
      ? [
          {
            title: "Pinned",
            value: shown.pinned ? "yes" : "",
            options: [{ value: "yes", label: "Pinned" }],
            onChange: (v: string) => setShown({ pinned: !!v }),
          },
        ]
      : []),
    ...((props.trails.some((t) => t.videos) && props.trails.some((t) => !t.videos)) || shown.videos
      ? [
          {
            title: "Videos",
            value: shown.videos ? "yes" : "",
            options: [{ value: "yes", label: "Has Videos" }],
            onChange: (v: string) => setShown({ videos: !!v }),
          },
        ]
      : []),
  ];
  const hasFilters = () => showModels() || toggleFacets().length > 0;
  const groups = createMemo(() => {
    const shown = matches().slice(0, limit());
    return [
      { label: "Pinned", items: shown.filter((t) => t.pinned) },
      { label: "", items: shown.filter((t) => !t.pinned) },
    ].filter((g) => g.items.length);
  });
  const held = () => props.trails.find((t) => t.ref === menuFor());
  const chosen = () => props.trails.filter((t) => selected().has(t.ref));
  return (
    <SidebarList
      label="Iterate"
      place="iterate:list"
      onRefresh={() => queryClient.invalidateQueries({ queryKey: ["sets"] })}
      search={
        <SearchField
          class="min-w-0 flex-1"
          label="Search Iterate"
          value={q()}
          onChange={(v) => {
            setQ(v);
            setLimit(SCREENFUL);
          }}
        />
      }
      sort={
        <SortMenu
          groups={SORTS}
          value={shown.sort}
          fallback=""
          onChange={(sort) => setShown({ sort })}
        />
      }
      filters={
        <FilterPopup
          active={filters()}
          disabled={!hasFilters() && !filters()}
          onReset={() => setShown(NO_FILTERS)}
        >
          <Show when={showModels()}>
            <ModelChoices
              value={shown.model}
              models={modelChoices()}
              onChange={(model) => setShown({ model })}
            />
          </Show>
          <Show when={toggleFacets().length}>
            <FilterFacets facets={toggleFacets()} />
          </Show>
        </FilterPopup>
      }
      primary={<NewTrail />}
      footer={
        <Show when={selecting()}>
          {/* Held above the keyboard, or clear of the home indicator, while the list scrolls with the window. */}
          <div class="pointer-events-none sticky bottom-(--kb) z-(--layer-raised) pb-[max(--spacing(3),calc(env(safe-area-inset-bottom)-var(--kb)))]">
            <SelectionBar
              inline
              count={selected().size}
              onExit={exitSelecting}
              total={matches().length}
              onAll={() => setSelected(new Set(matches().map((t) => t.ref)))}
            >
              <Show when={selected().size}>
                <Button
                  variant="ghost"
                  size="sm"
                  label="Delete"
                  class="shrink-0"
                  tone="danger"
                  disabled={chosen().some((t) => writing(t.ref))}
                  onClick={() =>
                    discard.trails(chosen(), (failed) =>
                      failed.length ? setSelected(new Set(failed)) : exitSelecting(),
                    )
                  }
                >
                  <Icon of={Trash2} />
                </Button>
              </Show>
            </SelectionBar>
          </div>
        </Show>
      }
    >
      <Show
        when={matches().length}
        fallback={
          props.loading ? (
            <LoadingState label="Loading Iterate" />
          ) : q().trim() || filters() ? (
            <Empty>No Matches</Empty>
          ) : (
            <Empty>No Sessions</Empty>
          )
        }
      >
        <ContextMenu items={() => (held() && !selecting() ? menu(held()!, true) : [])}>
          <div
            class="no-callout"
            onContextMenu={(e) => {
              const row = (e.target as HTMLElement).closest<HTMLElement>("[data-trail]");
              if (!row || selecting()) return e.preventDefault();
              setMenuFor(row.dataset.trail);
            }}
          >
            <For each={groups()} keyed={(g) => g.label}>
              {(g) => (
                <section aria-label={g().label || undefined}>
                  <Show when={g().label}>
                    <h3 class="px-2 pt-4 pb-1 text-xs font-medium text-muted">{g().label}</h3>
                  </Show>
                  <For each={g().items} keyed={(t) => t.ref}>
                    {(t) => (
                      <div
                        data-trail={t().ref}
                        aria-current={!selecting() && t().ref === trail() ? "page" : undefined}
                        class={[
                          "-mx-1.5 rounded-md px-1.5 tabular-nums hover:bg-default aria-[current]:bg-default",
                          { "bg-default": selecting() && selected().has(t().ref) },
                        ]}
                      >
                        <RecordRow
                          name={t().name}
                          oneLine
                          lead={<Cover ids={t().covers} />}
                          mark={
                            <Show when={selecting()}>
                              <Tick inline on={selected().has(t().ref)} />
                            </Show>
                          }
                          meta={`${t().making ? "Generating…" : count(t().steps, "Step")} · ${ago(t().latest)}`}
                          href={selecting() ? undefined : trailPath(t().ref)}
                          onOpen={() =>
                            selecting() ? toggleSelected(t().ref) : open(trailPath(t().ref))
                          }
                          menu={selecting() ? undefined : menu(t(), true)}
                        />
                      </div>
                    )}
                  </For>
                </section>
              )}
            </For>
          </div>
        </ContextMenu>
        <Show when={matches().length > limit()}>
          <Button variant="ghost" class="w-full" onClick={() => setLimit(limit() + SCREENFUL)}>
            Load More
          </Button>
        </Show>
      </Show>
    </SidebarList>
  );
}

/** A trail's newest steps in one frame, the latest largest; every row's is the same size. */
function Cover(props: { ids: number[] }) {
  return (
    <span
      class={[
        "grid h-14 w-21 shrink-0 gap-0.5 overflow-hidden rounded-md",
        {
          "grid-cols-2": props.ids.length === 2,
          "grid-cols-[minmax(0,2fr)_minmax(0,1fr)] grid-rows-2": props.ids.length > 2,
        },
      ]}
    >
      <For
        each={props.ids}
        keyed={(id) => id}
        fallback={
          <span class="grid size-full place-items-center bg-surface text-muted">
            <Icon of={TABS.iterate.icon} />
          </span>
        }
      >
        {(id, i) => (
          <img
            src={thumbUrl({ id: id() })}
            alt=""
            loading="lazy"
            decoding="async"
            draggable="false"
            class={[
              "size-full min-h-0 bg-default object-cover",
              { "row-span-2": i() === 0 && props.ids.length > 2 },
            ]}
          />
        )}
      </For>
    </span>
  );
}
