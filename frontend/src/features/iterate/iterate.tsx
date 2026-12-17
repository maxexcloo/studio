import { CircleAlert, Plus, X } from "lucide";
import { createEffect, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { documentScroller, scrollWithWindow } from "../../lib/document-scroll";
import { desktop } from "../../lib/viewport";
import { useAssistantModel } from "../../queries/composer";
import { cachedMedia } from "../../queries/media";
import { useRenameRun } from "../../queries/runs";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { useItemActions } from "../gallery/actions";
import { useAnimateRun } from "../gallery/animate-menu";
import { useItemJobs } from "../gallery/item-jobs";
import { page, scrollers } from "../shell/pages";
import { useOpenViewer } from "../viewer/link";
import { StepView } from "./step-view";
import { useSteps } from "./steps";
import { newTrail, setLatest, setWriter, trail } from "./trail";

/** The composer's height over the page while Iterate shows, so the last step scrolls clear of it. */
function useDockRoom() {
  const [room, setRoom] = createSignal(0, { ownedWrite: true });
  createEffect(
    () => page() === "iterate",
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

/** Iterate: the trail's steps, newest at the top, over the composer held open beneath them. */
export default function Iterate() {
  let scroller!: HTMLDivElement, end!: HTMLDivElement;
  const { steps, list } = useSteps();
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
  // A failed newest step says why above the composer, until dismissed or the next step.
  const [dismissed, setDismissed] = createSignal(0);
  const failed = () => {
    const job = steps()[0]?.job;
    return job?.status === "failed" && job.id !== dismissed() ? job : undefined;
  };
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
      class="pane flex h-full flex-col pt-2"
      style={{ "padding-bottom": `${room()}px`, "scroll-padding-bottom": `${room()}px` }}
    >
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
              {(s) => (
                <StepView step={s()}>
                  {/* New Trail sits on the newest step's heading, so the page needs no row of its own. */}
                  <Show when={steps()[0]?.key === s().key}>
                    <Button variant="secondary" size="sm" onClick={() => newTrail()}>
                      <Icon of={Plus} />
                      New Trail
                    </Button>
                  </Show>
                </StepView>
              )}
            </For>
          </div>
        </ContextMenu>
      </Show>
      <div ref={end} />
      <Show when={hasPlugin(me, "chat")}>
        <Writer />
      </Show>
      <Show when={failed()}>
        {(job) => (
          <div
            role="alert"
            class="fixed inset-x-0 z-(--layer-dock) px-(--dock-inset)"
            style={{ bottom: `${room() + 8}px` }}
          >
            <div class="mx-auto flex max-w-205 items-start gap-2 rounded-lg bg-surface p-3 shadow-(--overlay-shadow)">
              <Icon of={CircleAlert} class="mt-0.5 shrink-0 text-danger" />
              <div class="min-w-0 flex-1">
                <p class="text-sm font-semibold">Couldn't Generate</p>
                <p class="line-clamp-2 text-xs text-muted">{job().error ?? "The run failed."}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                label="Dismiss"
                onClick={() => setDismissed(job().id)}
              >
                <Icon of={X} />
              </Button>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
