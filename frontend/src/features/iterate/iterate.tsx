import { useNavigate } from "@solidjs/router";
import { ArrowDown, ArrowLeft, Ellipsis, Pencil, Shuffle } from "lucide";
import { createEffect, createSignal, For, onSettled, Show, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useBack } from "../../lib/back";
import {
  documentScroller,
  keepPlace,
  ownsWindow,
  placeOf,
  programmaticScroll,
  scrollWithWindow,
} from "../../lib/document-scroll";
import { desktop, wide } from "../../lib/viewport";
import { cachedMedia } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { reducedMotion, viewEnter } from "../../theme/motion";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { DetailHeader } from "../../ui/sidebar";
import { useItemActions } from "../gallery/actions";
import { page, scrollers } from "../shell/pages";
import { BESIDE, usePaneSwipe } from "../shell/pane-swipe";
import { useOpenViewer } from "../viewer/link";
import { useDiscard } from "./discard";
import { StepView } from "./step-view";
import { type Step, useSteps } from "./steps";
import {
  editPrompt,
  listing,
  pending,
  setBrowsing,
  setLatest,
  trail,
  varyPrompt,
  writer,
} from "./trail";
import { NewTrail, TrailList, useTrailMenu } from "./trail-list";
import { WriterChip } from "./writer";

/** The composer's height over the page while Iterate shows, so the last step scrolls clear of it. */
function useDockRoom() {
  const [room, setRoom] = createSignal(0, { ownedWrite: true });
  createEffect(
    () => page() === "iterate" && !listing(),
    (shown) => {
      if (!shown) return;
      let fit: ResizeObserver | undefined;
      // The dock is remade as pages change and loads after the page, and Chat's composer shares its
      // class: find it around its form, watching for it until it arrives.
      const attach = () => {
        const dock = document
          .querySelector("form[aria-label=Composer]")
          ?.closest<HTMLElement>(".composer-dock");
        if (!dock) return false;
        fit = new ResizeObserver(() => setRoom(dock.offsetHeight));
        fit.observe(dock);
        return true;
      };
      const wait = attach()
        ? undefined
        : new MutationObserver(() => attach() && wait!.disconnect());
      wait?.observe(document.body, { childList: true, subtree: true });
      return () => {
        wait?.disconnect();
        fit?.disconnect();
      };
    },
  );
  return room;
}

/**
 * Iterate: the open trail's steps, newest at the bottom, over the composer held open beneath them. The
 * list of trails is a sidebar beside them, and takes their place on phones and portrait tablets.
 */
export default function Iterate() {
  let root!: HTMLDivElement,
    aside!: HTMLElement,
    detail!: HTMLDivElement,
    scroller!: HTMLDivElement,
    content!: HTMLDivElement,
    top!: HTMLDivElement;
  const { steps, list, trails, loading } = useSteps();
  const shown = () => trails().find((t) => t.ref === trail());
  const trailMenu = useTrailMenu();
  const discard = useDiscard(steps);
  const openViewer = useOpenViewer();
  const trailContext = () => {
    const parts: string[] = [];
    const name = shown()?.name;
    if (name) parts.push(`Iterate trail: ${name}`);
    const recent = steps().slice(-4);
    for (const s of recent) {
      if (s.change) parts.push(`Trail change: ${s.change}`);
      else if (s.prompt) parts.push(`Trail step: ${s.prompt.slice(0, 220)}`);
    }
    return parts.join("\n") || undefined;
  };
  const actions = useItemActions({ trail, context: trailContext });
  const room = useDockRoom();
  const [menuFor, setMenuFor] = createSignal<StoreMedia>();
  const me = useMe();
  // A change rewrites the newest step's prompt, or that of the one before steps that were varied,
  // so varying again starts from the same prompt rather than from one of its variations.
  createEffect(() => {
    const written = steps().filter((s) => !s.writing);
    return (written.findLast((s) => !s.varied) ?? written.at(-1))?.prompt ?? "";
  }, setLatest);
  // A step sent since its trail opened settles in; what the trail opened with, or loads as it
  // scrolls, has its results already or comes before this is set.
  let settled: string | undefined;
  createEffect(
    () => (list.isPending ? undefined : trail()),
    (ref) => {
      settled = ref;
    },
  );
  const arrives = (step: Step) => settled === trail() && !step.items.length;
  // On a phone the page scrolls with the window while it shows, with distinct keys for the list and
  // each trail so the list's top never overwrites an open trail's place (lib/document-scroll.ts).
  const ownerKey = (listed: boolean) => (listed ? "iterate:list" : `iterate:${trail() ?? "new"}`);
  createEffect(
    () => (!desktop() && page() === "iterate" ? ownerKey(listing()) : undefined),
    (owner) => {
      scrollers.set("iterate", owner ? documentScroller() : scroller);
      return owner ? scrollWithWindow("page", owner) : undefined;
    },
  );
  useBack(
    () => listing() && page() === "iterate",
    () => setBrowsing(false),
  );
  const view = () => (desktop() ? scroller : documentScroller());
  const live = () =>
    page() === "iterate" && !listing() && (desktop() || ownsWindow(ownerKey(false)));
  // The trail follows its newest step until the reader scrolls up, then holds the step they're on
  // as others load or change size above it. A sent step glides into view; all else is at once.
  const [away, setAway] = createSignal(false, { ownedWrite: true });
  let atEnd = true,
    glide = false,
    lastTop = 0,
    held: { el: Element; top: number } | undefined;
  const hold = () => {
    const all = [...content.querySelectorAll("section")];
    const el = all.find((s) => s.getBoundingClientRect().top > 0) ?? all.at(-1);
    held = el && { el, top: el.getBoundingClientRect().top };
  };
  const settle = () => {
    if (!live()) return;
    const v = view();
    if (atEnd) {
      v.scrollTo({
        top: v.scrollHeight,
        behavior: glide && !reducedMotion.matches ? "smooth" : "instant",
      });
      setAway(false);
    }
    // Moving the scroll while iOS rubber-bands would cut it short, so the next scroll event settles it.
    else if (v.scrollTop < 0) return;
    else if (held?.el.isConnected) v.scrollTop += held.el.getBoundingClientRect().top - held.top;
    lastTop = v.scrollTop;
    if (!atEnd) hold();
  };
  const scrolled = () => {
    if (!live() || (!desktop() && programmaticScroll())) return;
    const v = view(),
      now = v.scrollTop,
      left = v.scrollHeight - v.clientHeight - now;
    // Past either end is iOS's rubber-banding, not the reader leaving it.
    if (now < 0 || left < -1) return;
    if (left < 2) {
      atEnd = true;
      glide = false;
    } else if (now < lastTop) atEnd = glide = false;
    lastTop = now;
    setAway(!atEnd && left > 80);
    if (!atEnd) hold();
  };
  // The list and the open trail share the window on a phone, each keeping its own place; another
  // trail opens at its newest step.
  let listTop = 0,
    opened: string | undefined;
  onSettled(() => {
    const keep = () => {
      if (listing() && ownsWindow("iterate:list") && !programmaticScroll()) listTop = scrollY;
      scrolled();
    };
    addEventListener("scroll", keep, { passive: true });
    const sizes = new ResizeObserver(() => {
      settle();
    });
    sizes.observe(content);
    sizes.observe(scroller);
    return () => {
      removeEventListener("scroll", keep);
      sizes.disconnect();
    };
  });
  createEffect(
    () => [listing(), live(), trail()] as const,
    ([atList, on, ref]) => {
      if (ref !== opened) {
        opened = ref;
        atEnd = true;
        glide = false;
        setAway(false);
      }
      if (atList && ownsWindow("iterate:list")) scrollTo(0, listTop);
      if (!on) return;
      const place = () => (atEnd ? settle() : live() && view().scrollTo(0, lastTop));
      place();
      // Again once lib/document-scroll.ts has restored the window, which may have grown meanwhile.
      let f2 = 0;
      const f1 = requestAnimationFrame(() => {
        f2 = requestAnimationFrame(place);
      });
      return () => {
        cancelAnimationFrame(f1);
        cancelAnimationFrame(f2);
      };
    },
  );
  // A trail settles in as it takes another's place, or the list's on a phone.
  createEffect(
    () => [trail(), listing()] as const,
    ([ref, atList], was) => {
      if (!was || atList || page() !== "iterate") return;
      // On a phone the pane swipe settles in the list's place itself.
      if (ref !== was[0] || (was[1] && desktop())) viewEnter(content);
    },
  );
  // The composer growing or shrinking changes the room beneath the steps.
  createEffect(room, settle);
  createEffect(
    () => pending()[0]?.key ?? 0,
    (key, was = 0) => {
      if (key <= was) return;
      atEnd = glide = true;
      settle();
    },
  );
  // Older steps load as the start of the trail comes near; watched anew after each page, as a short
  // one can leave it in view.
  createEffect(
    () => [desktop(), list.data?.pages.length] as const,
    ([own]) => {
      const near = new IntersectionObserver(
        ([e]) =>
          e?.isIntersecting &&
          list.hasNextPage &&
          !list.isFetchingNextPage &&
          void list.fetchNextPage(),
        { root: own ? scroller : null, rootMargin: "800px 0px 0px 0px" },
      );
      near.observe(top);
      return () => near.disconnect();
    },
  );
  // Desktops type in the dock held open here; phones get the composer's drawer, with room for a whole prompt.
  const navigate = useNavigate();
  const compose = () => {
    if (!desktop()) return navigate("/create");
    requestAnimationFrame(() => {
      const field = document.querySelector<HTMLTextAreaElement>(
        "form[aria-label=Composer] textarea",
      );
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(field.value.length, field.value.length);
    });
  };
  const edit = (prompt: string) => {
    editPrompt(prompt);
    compose();
  };
  const vary = (prompt: string) => {
    varyPrompt(prompt);
    compose();
  };
  /** A tile's menu: its own prompt's actions, then those it has everywhere. */
  const tileMenu = (m: StoreMedia): MenuItem[] => {
    const shared = actions.context(m);
    if (m.kind !== "image" || !m.prompt) return shared;
    return [
      { label: "Edit Prompt", icon: <Icon of={Pencil} />, onSelect: () => edit(m.prompt) },
      ...(writer()
        ? [{ label: "Vary", icon: <Icon of={Shuffle} />, onSelect: () => vary(m.prompt) }]
        : []),
      ...shared.map((item, i) => (i ? item : { ...item, divider: true })),
    ];
  };
  const at = (e: Event) =>
    cachedMedia(Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id));
  const ids = () => steps().flatMap((s) => s.items.map((m) => m.id));
  // A phone's list and open trail share the window, the other drawn beside for a swipe to bring in.
  usePaneSwipe({
    page: "iterate",
    root: () => root,
    list: () => aside,
    item: () => detail,
    atList: listing,
    placeOf: (listed) =>
      placeOf(ownerKey(listed)) ?? (listed ? listTop : atEnd ? undefined : lastTop),
    keepPlace: (listed, at) => {
      if (listed) listTop = at;
      else lastTop = at;
      keepPlace(ownerKey(listed), at);
    },
    show: setBrowsing,
  });
  return (
    <div ref={root} class="flex h-full touch-pan-y">
      <Show when={wide() || listing() || !desktop()}>
        <aside
          ref={aside}
          aria-label="Trails"
          inert={!wide() && !listing()}
          class={[
            "flex min-w-0 flex-1 flex-col px-3 pt-2 max-lg:animate-view-enter pb-(--safe-bottom) lg:w-80 lg:flex-none lg:border-r lg:border-separator lg:py-3",
            !desktop() && !listing() && BESIDE,
          ]}
        >
          <TrailList trails={trails()} loading={loading()} />
        </aside>
      </Show>
      <div
        ref={detail}
        hidden={desktop() && listing()}
        inert={listing()}
        class={["relative flex min-h-0 min-w-0 flex-1 flex-col", !desktop() && listing() && BESIDE]}
      >
        <DetailHeader
          title={shown()?.name ?? "New Trail"}
          back={
            <Button
              variant="ghost"
              class="-ml-3 shrink-0 lg:hidden"
              onClick={() => setBrowsing(true)}
            >
              <Icon of={ArrowLeft} />
              Trails
            </Button>
          }
        >
          <Show when={hasPlugin(me, "chat")}>
            <WriterChip />
          </Show>
          <Show when={steps().length}>
            <NewTrail class="lg:hidden" />
          </Show>
          <Show when={shown()}>
            {(t) => (
              <Menu
                label="Trail Actions"
                trigger={(p) => (
                  <Button {...p} variant="ghost" label="Trail Menu" class="-mr-2">
                    <Icon of={Ellipsis} />
                  </Button>
                )}
                items={trailMenu(t())}
              />
            )}
          </Show>
        </DetailHeader>
        <div
          ref={scroller}
          onScroll={scrolled}
          class="pane flex min-h-0 flex-1 flex-col [overflow-anchor:none]"
          style={{ "padding-bottom": `${room()}px`, "scroll-padding-bottom": `${room()}px` }}
        >
          <div ref={content} class="flex flex-1 flex-col">
            <div ref={top} />
            <Show
              when={steps().length}
              fallback={
                list.isPending ? (
                  <LoadingState label="Loading Trail" />
                ) : (
                  <Empty title="Start a Trail">
                    Describe a picture, then type a change such as "Add wings" to make the next
                    step.
                  </Empty>
                )
              }
            >
              <ContextMenu class="mt-auto" items={() => (menuFor() ? tileMenu(menuFor()!) : [])}>
                <div
                  class="no-callout"
                  onClick={(e) => {
                    // A picture's Animate button opens its menu; the rest of the tile opens the picture.
                    if ((e.target as HTMLElement).closest("[data-animate]")) return;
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
                    {(s) => (
                      <StepView
                        step={s()}
                        arrives={untrack(() => arrives(s()))}
                        onEdit={edit}
                        onVary={vary}
                        onDelete={() => discard.step(s())}
                        actions={actions}
                      />
                    )}
                  </For>
                </div>
              </ContextMenu>
            </Show>
          </div>
        </div>
        <Show when={live() && away()}>
          <Button
            variant="secondary"
            size="sm"
            label="Scroll to Newest"
            class={[
              "left-1/2 z-10 animate-rise -translate-x-1/2 shadow-overlay",
              desktop() ? "absolute" : "fixed",
            ]}
            style={{
              bottom: desktop()
                ? `${room() + 12}px`
                : room()
                  ? `${room() + 12}px`
                  : "calc(var(--safe-bottom) + 12px)",
            }}
            onClick={() => {
              atEnd = true;
              glide = true;
              setAway(false);
              settle();
            }}
          >
            <Icon of={ArrowDown} />
          </Button>
        </Show>
      </div>
    </div>
  );
}
