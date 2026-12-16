import { Plus } from "lucide";
import { createEffect, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { documentScroller, scrollWithWindow } from "../../lib/document-scroll";
import { desktop } from "../../lib/viewport";
import { cachedMedia } from "../../queries/media";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Page } from "../../ui/page";
import { useItemActions } from "../gallery/actions";
import { page, scrollers } from "../shell/pages";
import { useOpenViewer } from "../viewer/link";
import { StepView } from "./step-view";
import { useSteps } from "./steps";
import { newTrail } from "./trail";

/** The composer's height over the page, so the last step scrolls clear of it. */
function useDockRoom() {
  const [room, setRoom] = createSignal(0, { ownedWrite: true });
  onSettled(() => {
    const dock = document.querySelector(".composer-dock");
    if (!dock) return;
    const fit = new ResizeObserver(() => setRoom((dock as HTMLElement).offsetHeight));
    fit.observe(dock);
    return () => fit.disconnect();
  });
  return room;
}

/** Iterate: the trail's steps, newest at the top, over the composer held open beneath them. */
export default function Iterate() {
  let scroller!: HTMLDivElement, end!: HTMLDivElement;
  const { steps, list } = useSteps();
  const openViewer = useOpenViewer();
  const actions = useItemActions();
  const room = useDockRoom();
  const [menuFor, setMenuFor] = createSignal<StoreMedia>();
  // On a phone the page scrolls with the window while it shows, as lib/document-scroll.ts sets out.
  createEffect(
    () => !desktop() && page() === "iterate",
    (own) => {
      scrollers.set("iterate", own ? documentScroller() : scroller);
      return own ? scrollWithWindow("page", "iterate") : undefined;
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
    <div
      ref={scroller}
      class="pane flex h-full flex-col"
      style={{ "padding-bottom": `${room()}px`, "scroll-padding-bottom": `${room()}px` }}
    >
      <Page class="flex h-12 shrink-0 items-center">
        <span class="flex-1" />
        <Button variant="secondary" size="sm" onClick={newTrail}>
          <Icon of={Plus} />
          New Trail
        </Button>
      </Page>
      <Show
        when={steps().length}
        fallback={
          list.isPending ? (
            <LoadingState label="Loading Trail" />
          ) : (
            <Empty title="Start a Trail">
              Describe a picture to make the first step. Each Generate adds a step above the last.
            </Empty>
          )
        }
      >
        <ContextMenu items={() => (menuFor() ? actions.context(menuFor()!) : [])}>
          <div
            class="[-webkit-touch-callout:none]"
            onClick={(e) => {
              const m = at(e);
              if (m) openViewer(m, ids());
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
    </div>
  );
}
