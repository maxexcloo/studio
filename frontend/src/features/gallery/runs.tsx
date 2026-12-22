import { Columns2, MessageSquare, Pencil, Plug } from "lucide";
// The Runs view: a card per run, those from one chat, MCP conversation, Dream project or comparison under its heading.
import { createMemo, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreGallerySet } from "../../api/types.gen";
import { ago, count } from "../../lib/format";
import { modelName, useModels } from "../../queries/models";
import { useRenameRun, useRuns } from "../../queries/runs";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { TABS } from "../shell/pages";
import { Card } from "./card";
import { originName } from "./origins";
import { choices, choose, setTransient, galleryPage, type Kind } from "./state";

/** Origins whose runs belong to a thread: a chat, an MCP conversation, a Dream project or comparison. */
const THREADED = ["chat", "compare", "dream", "mcp"];
const threadOf = (r: StoreGallerySet) =>
  THREADED.includes(r.origin) && r.originRef ? `${r.origin}:${r.originRef}` : undefined;
const runTitle = (r: StoreGallerySet) => r.title || r.name || "Untitled Run";

type Fold = { thread?: string; runs: StoreGallerySet[] };
/** Runs in a row from one thread fold under it; a lone run stays among its neighbours' grid. */
function fold(runs: StoreGallerySet[]): Fold[] {
  const folds: Fold[] = [];
  for (const run of runs) {
    const thread = threadOf(run);
    const last = folds.at(-1);
    if (last && thread && last.thread === thread) last.runs.push(run);
    else folds.push({ thread, runs: [run] });
  }
  const merged: Fold[] = [];
  for (const f of folds) {
    const loose = f.runs.length > 1 ? f : { runs: f.runs };
    const last = merged.at(-1);
    if (last && !last.thread && !loose.thread) last.runs.push(...loose.runs);
    else merged.push(loose);
  }
  return merged;
}

const grid = "grid grid-cols-2 gap-3 md:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]";

/** Each thread's icon and what its link opens; an MCP conversation has no page in Studio. */
const THREADS: Record<string, { icon: typeof MessageSquare; open?: string; path?: string }> = {
  chat: { icon: MessageSquare, open: "Open Chat", path: "/chat/" },
  compare: { icon: Columns2, open: "Open Comparison", path: "/compare/" },
  dream: { icon: TABS.dream.icon, open: "Open Project", path: "/library/projects?project=" },
  mcp: { icon: Plug },
};

function Heading(props: { run: StoreGallerySet; count: number }) {
  const me = useMe();
  const thread = () => THREADS[props.run.origin]!;
  return (
    <div class="flex items-center justify-between gap-2 pt-2">
      <h2 class="flex min-w-0 items-center gap-2 text-sm font-semibold">
        <Icon of={thread().icon} class="shrink-0" />
        <span class="truncate">
          {originName(props.run.origin)}
          {props.run.originDetail ? ` · ${props.run.originDetail}` : ""}
        </span>
      </h2>
      <span class="flex shrink-0 items-center gap-3 text-sm text-muted">
        <Show when={thread().path && hasPlugin(me, props.run.origin)}>
          <a
            href={thread().path! + props.run.originRef}
            class="rounded-sm whitespace-nowrap underline outline-none focus-visible:status-focused"
          >
            {thread().open}
          </a>
        </Show>
        <span class="whitespace-nowrap">{count(props.count, "Run")}</span>
      </span>
    </div>
  );
}

export function Runs(props: { kind: Kind; atTop: boolean }) {
  const c = () => choices(props.kind);
  const list = useRuns(() => ({
    kind: props.kind,
    q: c().q.trim() || undefined,
    sort: c().runSort === "newest" ? undefined : c().runSort,
  }));
  const rename = useRenameRun();
  const models = useModels();
  // Runs that arrive while the view is down the page wait above it until it is back at the top,
  // so the cards in view don't each move along a place.
  const runs = createMemo((shown?: StoreGallerySet[]) => {
    const all = list.data?.pages.flatMap((p) => p.items ?? []) ?? [];
    if (props.atTop || !shown?.length) return all;
    const first = shown[0]!.id;
    return all.slice(
      Math.max(
        0,
        all.findIndex((r) => r.id === first),
      ),
    );
  });
  const open = (r: StoreGallerySet) => {
    // The run's results show in the gallery's grid, narrowed to it.
    choose(props.kind, { view: "all" });
    setTransient(props.kind, { set: { id: r.id, title: runTitle(r), from: "runs" } });
    window.scrollTo({ top: 0 });
  };
  return (
    <Show
      when={runs().length}
      fallback={
        <Empty>
          {c().q.trim() ? "No runs match." : "No runs yet. Each groups one generation's results."}
        </Empty>
      }
    >
      <div class="space-y-4">
        <For each={fold(runs())} keyed={(f) => f.runs[0]!.id}>
          {(f) => (
            <section class="space-y-2">
              <Show when={f().thread}>
                <Heading run={f().runs[0]} count={f().runs.length} />
              </Show>
              <div class={grid}>
                <For each={f().runs} keyed={(r) => r.id}>
                  {(r) => (
                    <Card
                      label={`Open ${runTitle(r())}`}
                      onOpen={() => open(r())}
                      cover={
                        <div class="grid aspect-4/3 place-items-center overflow-hidden rounded-md bg-default">
                          <Show
                            when={r().cover}
                            fallback={
                              <Icon
                                of={TABS[galleryPage(props.kind)].icon}
                                class="size-8 text-muted"
                              />
                            }
                          >
                            {(id) => (
                              <img
                                src={thumbUrl({ id: id() })}
                                alt=""
                                loading="lazy"
                                class="size-full bg-cover object-cover transition-[scale] duration-(--duration-base) ease-(--ease-out) [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.015]"
                              />
                            )}
                          </Show>
                        </div>
                      }
                      title={runTitle(r())}
                      trailing={
                        <Button
                          variant="ghost"
                          size="sm"
                          label={`Rename ${runTitle(r())}`}
                          onClick={() =>
                            askText({
                              title: "Rename Run",
                              label: "Title",
                              action: "Rename",
                              initial: runTitle(r()),
                              run: (title) => void rename.mutate({ id: r().id, title }),
                            })
                          }
                        >
                          <Icon of={Pencil} />
                        </Button>
                      }
                      details={[
                        !f().thread && r().origin !== "composer"
                          ? `${originName(r().origin)}${r().model ? " · " : ""}${r().model ? modelName(models.data, r().model) : ""}`
                          : r().model
                            ? modelName(models.data, r().model)
                            : "",
                        `${count(r().members, "Item")} · ${ago(r().latest)}`,
                      ].filter(Boolean)}
                    />
                  )}
                </For>
              </div>
            </section>
          )}
        </For>
        <Show when={list.hasNextPage}>
          <div class="flex justify-center pb-4">
            <Button
              variant="secondary"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Load More Runs
            </Button>
          </div>
        </Show>
      </div>
    </Show>
  );
}
