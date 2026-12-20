import { useNavigate } from "@solidjs/router";
import { Images, Pencil, Plus, Search, Trash2 } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { ago, count } from "../../lib/format";
import { useRenameRun } from "../../queries/runs";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Empty, LoadingState } from "../../ui/empty";
import { RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { TextField } from "../../ui/text-field";
import { askText } from "../gallery/dialogs";
import { TABS } from "../shell/pages";
import { useDiscard } from "./discard";
import type { Trail } from "./steps";
import { newTrail, openTrail, pending, trail } from "./trail";

/** How many trails show at first, and how many more each Load More adds. */
const SCREENFUL = 50;

/**
 * A trail's menu, shared by its row and the open trail's header. All but Delete wait for the trail's
 * first result; Delete waits for a step being written, which can't be stopped before it has a job.
 */
export function useTrailMenu() {
  const navigate = useNavigate();
  const rename = useRenameRun();
  const discard = useDiscard();
  return (t: Trail): MenuItem[] => [
    {
      label: "Show in Gallery",
      icon: <Icon of={Images} />,
      disabled: !t.first,
      onSelect: () => navigate(`/images?origin-ref=${t.ref}`),
    },
    {
      label: "Rename…",
      divider: true,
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
      label: "Delete",
      icon: <Icon of={Trash2} />,
      danger: true,
      divider: true,
      disabled: pending().some((p) => p.trail === t.ref && !p.jobs.length),
      onSelect: () => discard.trail(t),
    },
  ];
}

/** New Trail, beside the list's search and, on phones, in the open trail's header. */
export function NewTrail(props: { class?: string }) {
  return (
    <Button variant="ghost" label="New Trail" class={props.class} onClick={() => newTrail()}>
      <Icon of={Plus} />
    </Button>
  );
}

/** The account's trails by their pictures, newest first, searchable over every step's prompt. */
export function TrailList(props: { trails: Trail[]; loading: boolean }) {
  const menu = useTrailMenu();
  const [q, setQ] = createSignal("");
  const [limit, setLimit] = createSignal(SCREENFUL);
  const [menuFor, setMenuFor] = createSignal<string>();
  const matches = createMemo(() => {
    const words = q().trim().toLowerCase();
    return words ? props.trails.filter((t) => t.text.includes(words)) : props.trails;
  });
  const held = () => props.trails.find((t) => t.ref === menuFor());
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2">
      <div class="flex shrink-0 items-center gap-1">
        <TextField
          class="min-w-0 flex-1"
          label="Search Trails"
          hideLabel
          value={q()}
          onChange={(v) => {
            setQ(v);
            setLimit(SCREENFUL);
          }}
          placeholder="Search Trails"
          icon={<Icon of={Search} />}
          inputmode="search"
        />
        <NewTrail />
      </div>
      <nav aria-label="Trails" class="pane -mx-2 flex min-h-0 flex-1 flex-col px-2">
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
          <ContextMenu items={() => (held() ? menu(held()!) : [])}>
            <div
              class="[-webkit-touch-callout:none]"
              onContextMenu={(e) => {
                const row = (e.target as HTMLElement).closest<HTMLElement>("[data-trail]");
                if (!row) return e.preventDefault();
                setMenuFor(row.dataset.trail);
              }}
            >
              <For each={matches().slice(0, limit())} keyed={(t) => t.ref}>
                {(t) => (
                  <div
                    data-trail={t().ref}
                    aria-current={t().ref === trail() ? "page" : undefined}
                    class="-mx-1.5 rounded-md px-1.5 tabular-nums hover:bg-default aria-[current]:bg-default"
                  >
                    <RecordRow
                      name={t().name}
                      lead={<Cover ids={t().covers} />}
                      meta={`${t().making ? "Generating…" : count(t().steps, "Step")} · ${ago(t().latest)}`}
                      onOpen={() => openTrail(t().ref)}
                      menu={menu(t())}
                    />
                  </div>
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
      </nav>
    </div>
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
