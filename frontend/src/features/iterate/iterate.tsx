import { ArrowLeft, Ellipsis } from "lucide";
import { createEffect, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useBack } from "../../lib/back";
import { documentScroller, ownsWindow, scrollWithWindow } from "../../lib/document-scroll";
import { desktop, wide } from "../../lib/viewport";
import { useAssistantModel } from "../../queries/composer";
import { cachedMedia } from "../../queries/media";
import { useRenameRun } from "../../queries/runs";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { useItemActions } from "../gallery/actions";
import { useAnimateRun } from "../gallery/animate-menu";
import { useItemJobs } from "../gallery/item-jobs";
import { page, scrollers } from "../shell/pages";
import { useOpenViewer } from "../viewer/link";
import { StepView } from "./step-view";
import { useSteps } from "./steps";
import { listing, setBrowsing, setLatest, setWriter, trail } from "./trail";
import { NewTrail, TrailList, useTrailMenu } from "./trail-list";

/** The composer's height over the page while Iterate shows, so the last step scrolls clear of it. */
function useDockRoom() {
  const [room, setRoom] = createSignal(0, { ownedWrite: true });
  createEffect(
    () => page() === "iterate" && !listing(),
    (shown) => {
      // The dock is remade as pages change, and Chat's composer shares its class: find it around its form.
      const dock =
        shown && document.querySelector("form[aria-label=Composer]")?.closest(".composer-dock");
      if (!dock) return;
      const fit = new ResizeObserver(() => setRoom((dock as HTMLElement).offsetHeight));
      fit.observe(dock);
      return () => fit.disconnect();
    },
  );
  return room;
}

/** Hands the trail the chat model that rewrites a change; mounted only while Chat runs. */
function Writer() {
  const model = useAssistantModel();
  createEffect(model, setWriter);
  onCleanup(() => setWriter(""));
  return null;
}

/**
 * Iterate: the open trail's steps, newest at the top, over the composer held open beneath them. The
 * list of trails is a sidebar beside them, and takes their place on phones and portrait tablets.
 */
export default function Iterate() {
  let scroller!: HTMLDivElement, end!: HTMLDivElement;
  const { steps, list, trails, loading } = useSteps();
  const shown = () => trails().find((t) => t.ref === trail());
  const trailMenu = useTrailMenu();
  const openViewer = useOpenViewer();
  const actions = useItemActions();
  const animating = useAnimateRun(useItemJobs({ trail }));
  const room = useDockRoom();
  const [menuFor, setMenuFor] = createSignal<StoreMedia>();
  const me = useMe();
  const rename = useRenameRun();
  // A change rewrites the newest step's prompt.
  createEffect(() => steps()[0]?.prompt ?? "", setLatest);
  // The change that wrote a step is its set's title, so the trail keeps it once the set exists.
  const titled = new Set<number>();
  createEffect(
    () =>
      steps().flatMap((s) =>
        s.change && s.job?.setId && !s.items[0]?.setTitle ? [[s.job.setId, s.change] as const] : [],
      ),
    (named) => {
      for (const [id, title] of named)
        if (!titled.has(id)) {
          titled.add(id);
          rename.mutate({ id, title });
        }
    },
  );
  // On a phone the page scrolls with the window while it shows, as lib/document-scroll.ts sets out.
  createEffect(
    () => !desktop() && page() === "iterate",
    (own) => {
      scrollers.set("iterate", own ? documentScroller() : scroller);
      return own ? scrollWithWindow("page", "iterate") : undefined;
    },
  );
  useBack(
    () => listing() && page() === "iterate",
    () => setBrowsing(false),
  );
  // The list and the open trail share the window on a phone, each keeping its own place; another
  // trail opens at its newest step.
  const places = { list: 0, trail: 0 };
  let opened: string | undefined;
  onSettled(() => {
    const keep = () => {
      if (ownsWindow("iterate")) places[listing() ? "list" : "trail"] = scrollY;
    };
    addEventListener("scroll", keep, { passive: true });
    return () => removeEventListener("scroll", keep);
  });
  createEffect(
    () => [listing(), trail()] as const,
    ([atList, ref]) => {
      if (ref !== opened) places.trail = scroller.scrollTop = 0;
      opened = ref;
      if (ownsWindow("iterate")) scrollTo(0, places[atList ? "list" : "trail"]);
    },
  );
  // Older steps load as the end of the trail comes near.
  onSettled(() => {
    const near = new IntersectionObserver(
      ([e]) =>
        e?.isIntersecting &&
        list.hasNextPage &&
        !list.isFetchingNextPage &&
        void list.fetchNextPage(),
      { rootMargin: "800px" },
    );
    near.observe(end);
    onCleanup(() => near.disconnect());
  });
  const at = (e: Event) =>
    cachedMedia(Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id));
  const ids = () => steps().flatMap((s) => s.items.map((m) => m.id));
  return (
    <div class="flex h-full">
      <Show when={wide() || listing()}>
        <aside
          aria-label="Trails"
          class="flex min-w-0 flex-1 flex-col px-3 pt-2 pb-(--safe-bottom) lg:w-72 lg:flex-none lg:border-r lg:border-separator lg:py-3"
        >
          <TrailList trails={trails()} loading={loading()} />
        </aside>
      </Show>
      <div
        ref={scroller}
        hidden={listing()}
        class="pane flex min-w-0 flex-1 flex-col"
        style={{ "padding-bottom": `${room()}px`, "scroll-padding-bottom": `${room()}px` }}
      >
        <div class="sticky top-(--shell-top) z-(--layer-raised) shrink-0 bg-(--surface-translucent) backdrop-blur-(--blur-surface) backdrop-saturate-150">
          <Page class="flex h-12 items-center gap-1">
            <Button
              variant="ghost"
              class="-ml-3 shrink-0 lg:hidden"
              onClick={() => setBrowsing(true)}
            >
              <Icon of={ArrowLeft} />
              Trails
            </Button>
            <h2 class="min-w-0 flex-1 truncate text-base font-medium">
              {shown()?.name ?? "New Trail"}
            </h2>
            <Show when={steps().length}>
              <NewTrail class="lg:hidden" />
            </Show>
            <Show when={shown()}>
              {(t) => (
                <Menu
                  trigger={(p) => (
                    <Button {...p} variant="ghost" label="Trail Menu" class="-mr-2">
                      <Icon of={Ellipsis} />
                    </Button>
                  )}
                  items={trailMenu(t())}
                />
              )}
            </Show>
          </Page>
        </div>
        <Show
          when={steps().length}
          fallback={
            list.isPending ? (
              <LoadingState label="Loading Trail" />
            ) : (
              <Empty title="Start a Trail">
                Describe a picture, then type a change such as "Add wings" to make the next step.
              </Empty>
            )
          }
        >
          <ContextMenu items={() => (menuFor() ? actions.context(menuFor()!) : [])}>
            <div
              class="[-webkit-touch-callout:none]"
              onClick={(e) => {
                const m = at(e);
                if (!m) return;
                // A picture's play button animates it as the item menu's Animate does; the rest of the tile opens it.
                if ((e.target as HTMLElement).closest("[data-animate]")) animating.run(m, {});
                else openViewer(m, ids());
              }}
              onKeyDown={(e) => {
                const el = e.target as HTMLElement;
                if ((e.key === "Enter" || e.key === " ") && el.dataset.id) {
                  e.preventDefault();
                  el.click();
                }
              }}
              onContextMenu={(e) => {
                const m = at(e);
                if (!m) return e.preventDefault();
                setMenuFor(m);
              }}
            >
              <For each={steps()} keyed={(s) => s.key}>
                {(s) => <StepView step={s()} />}
              </For>
            </div>
          </ContextMenu>
        </Show>
        <div ref={end} />
        <Show when={hasPlugin(me, "chat")}>
          <Writer />
        </Show>
      </div>
    </div>
  );
}
