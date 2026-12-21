import { useNavigate } from "@solidjs/router";
import { Images, Pencil, Pin, PinOff, Plus, SquareCheck, Trash2 } from "lucide";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { useBack } from "../../lib/back";
import { ago, count } from "../../lib/format";
import { usePinRun, useRenameRun } from "../../queries/runs";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { askText } from "../../ui/dialogs";
import { Empty, LoadingState } from "../../ui/empty";
import { RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { SelectionBar, Tick } from "../../ui/selection-bar";
import { SidebarList } from "../../ui/sidebar";
import { SearchField } from "../../ui/text-field";
import { TABS } from "../shell/pages";
import { useDiscard } from "./discard";
import {
  exitSelecting,
  selected,
  selecting,
  setSelected,
  setSelecting,
  toggleSelected,
} from "./selection";
import type { Trail } from "./steps";
import { newTrail, openTrail, pending, trail } from "./trail";

/** How many trails show at first, and how many more each Load More adds. */
const SCREENFUL = 50;

/**
 * A trail's menu, shared by its row (which adds Select at the top and Pin) and the open trail's
 * header, ordered as Chat's: Select, organising, the gallery, then Delete. All but Select and Delete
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
          {
            label: t.pinned ? "Unpin" : "Pin",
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
          title: "Rename Trail",
          label: "Title",
          action: "Rename",
          initial: t.name,
          run: (title) => rename.mutate({ id: t.first!, title }),
        }),
    },
    {
      label: "Show in Gallery",
      divider: true,
      icon: <Icon of={Images} />,
      disabled: !t.first,
      onSelect: () => navigate(`/images?origin-ref=${t.ref}`),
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

/** New Trail, beside the list's search and, on phones, in the open trail's header. */
export function NewTrail(props: { class?: string }) {
  return (
    <Button variant="ghost" label="New Trail" class={props.class} onClick={() => newTrail()}>
      <Icon of={Plus} />
    </Button>
  );
}

/**
 * The account's trails by their pictures, pinned ones first and then newest first, searchable over
 * every step's prompt.
 */
export function TrailList(props: { trails: Trail[]; loading: boolean }) {
  useBack(selecting, exitSelecting);
  onCleanup(exitSelecting);
  const menu = useTrailMenu();
  const discard = useDiscard();
  const [q, setQ] = createSignal("");
  const [limit, setLimit] = createSignal(SCREENFUL);
  const [menuFor, setMenuFor] = createSignal<string>();
  const matches = createMemo(() => {
    const words = q().trim().toLowerCase();
    const found = words ? props.trails.filter((t) => t.text.includes(words)) : props.trails;
    return [...found.filter((t) => t.pinned), ...found.filter((t) => !t.pinned)];
  });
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
      label="Trails"
      search={
        <SearchField
          class="min-w-0 flex-1"
          label="Search Trails"
          value={q()}
          onChange={(v) => {
            setQ(v);
            setLimit(SCREENFUL);
          }}
        />
      }
      action={<NewTrail />}
      footer={
        <Show when={selecting()}>
          {/* Held above the keyboard, or clear of the home indicator, while the list scrolls with the window. */}
          <div class="sticky bottom-(--kb) bg-background pb-[max(0px,calc(env(safe-area-inset-bottom)-var(--kb)))]">
            <SelectionBar
              inline
              count={selected().size}
              onExit={exitSelecting}
              select={[
                {
                  label: "All",
                  onSelect: () => setSelected(new Set(matches().map((t) => t.ref))),
                },
                { label: "None", onSelect: () => setSelected(new Set<string>()) },
              ]}
            >
              <Show when={selected().size}>
                <Button
                  variant="ghost"
                  size="sm"
                  class="shrink-0 text-danger"
                  disabled={chosen().some((t) => writing(t.ref))}
                  onClick={() => discard.trails(chosen(), exitSelecting)}
                >
                  <Icon of={Trash2} />
                  Delete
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
            <LoadingState label="Loading Trails" />
          ) : (
            <Empty>{q().trim() ? "No trails match." : "No trails."}</Empty>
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
                          lead={
                            <>
                              <Show when={selecting()}>
                                <Tick inline on={selected().has(t().ref)} />
                              </Show>
                              <Cover ids={t().covers} />
                            </>
                          }
                          meta={`${t().making ? "Generating…" : count(t().steps, "Step")} · ${ago(t().latest)}`}
                          onOpen={() =>
                            selecting() ? toggleSelected(t().ref) : openTrail(t().ref)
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
