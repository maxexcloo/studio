import { useLocation, useNavigate } from "@solidjs/router";
import { ArrowLeft, GitBranch, Pencil, Shuffle } from "lucide";
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { listing, newTrailPath, trail, trailAt, trailPath } from "../../app/openers/trails";
import { page, scrollers } from "../../app/pages/pages";
import { useOpenViewer } from "../../app/viewer/viewer-link";
import { leave } from "../../lib/history/back";
import { follow } from "../../lib/history/link";
import { fadeIn, reducedMotion } from "../../lib/screen/motion";
import { desktop, wide } from "../../lib/screen/viewport";
import {
  documentScroller,
  ownsWindow,
  programmaticScroll,
  scrollWithWindow,
} from "../../lib/scroll/document-scroll";
import { watchPress } from "../../lib/scroll/pressing";
import { onScrollFrame } from "../../lib/scroll/scroll-frame";
import { cachedMedia } from "../../queries/media/media";
import { Button } from "../../ui/buttons/button";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { ContextMenu } from "../../ui/menus/context-menu";
import { Menu, type MenuItem, MoreButton } from "../../ui/menus/menu";
import { NewPill } from "../../ui/notices/new-pill";
import { DetailHeader } from "../../ui/pages/sidebar";
import {
  editPrompt,
  pending,
  setLatest,
  settleTrail,
  varyPrompt,
  writer,
} from "../composer/prompt/trail";
import { useItemActions } from "../items/menus/actions";
import { useDiscard } from "./discard";
import type { Step } from "./join";
import { ABOUT, StepView } from "./step-view";
import { useSteps } from "./steps";
import { NewTrail, TrailList, useOpenTrail, useTrailMenu } from "./trail-list";

/** The composer's height over the page while Iterate shows, so the last step scrolls clear of it. */
function useDockRoom() {
  const [room, setRoom] = createSignal(0);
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
        // Read now, as the observer's first report comes a frame after the steps have shown.
        setRoom(dock.offsetHeight);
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
  let scroller!: HTMLDivElement, content!: HTMLDivElement, top!: HTMLDivElement;
  const { steps, list, trails, loading } = useSteps();
  const shown = () => trails().find((t) => t.ref === trail());
  const trailMenu = useTrailMenu();
  const discard = useDiscard(steps);
  const openTrail = useOpenTrail();
  const openViewer = useOpenViewer();
  const actions = useItemActions({ trail });
  const room = useDockRoom();
  const [menuFor, setMenuFor] = createSignal<StoreMedia>();
  // A change rewrites the newest step's prompt, or that of the one before steps that were varied,
  // so varying again starts from the same prompt rather than from one of its variations.
  createEffect(
    () => {
      const written = steps().filter((s) => !s.writing);
      return (written.findLast((s) => !s.varied) ?? written.at(-1))?.prompt ?? "";
    },
    (step) => void setLatest(step),
  );
  createEffect(trail, (_ref, was) => {
    if (was) settleTrail();
  });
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
  // On a phone the list scrolls with the window while it shows (lib/scroll/document-scroll.ts). An open trail
  // always scrolls its own pane, as Chat's thread does, so the composer stays anchored beneath it.
  createEffect(
    () => !desktop() && page() === "iterate" && listing(),
    (own) => {
      scrollers.set("iterate", own ? documentScroller() : scroller);
      return own ? scrollWithWindow("page", "iterate:list") : undefined;
    },
  );
  // An address naming no trail takes that of the one shown; where there is no room beside it, it is the list.
  const location = useLocation(),
    navigate = useNavigate();
  createEffect(
    () => {
      const at = location.pathname;
      if (!/^\/iterate(\/|$)/.test(at) || trailAt(at)) return;
      return wide() ? trailPath(trail()) : at === "/iterate" ? undefined : "/iterate";
    },
    (to) => {
      if (to) navigate(to, { replace: true, scroll: false });
    },
  );
  const live = () => page() === "iterate" && !listing();
  // The trail follows its newest step until the reader scrolls up, then holds the step they're on
  // as others load or change size above it. A sent step glides into view; all else is at once.
  const [away, setAway] = createSignal(false);
  let atEnd = true,
    glide = false,
    lastTop = 0,
    // Where each step starts down the trail, as it was last laid out.
    starts = new Map<Element, number>();
  const startsNow = () => {
    const from = content.getBoundingClientRect().top;
    return new Map<Element, number>(
      [...content.querySelectorAll("section")].map((s) => [
        s,
        s.getBoundingClientRect().top - from,
      ]),
    );
  };
  let press: ReturnType<typeof watchPress> | undefined;
  const settle = () => {
    // At its end before it shows too, as when a swipe draws it beside another page.
    if (!atEnd && !live()) return;
    if (atEnd && press?.pressed()) return;
    if (atEnd) {
      scroller.scrollTo({
        top: scroller.scrollHeight,
        behavior: glide && !reducedMotion.matches ? "smooth" : "instant",
      });
      setAway(false);
      starts.clear();
    } else {
      const top = scroller.scrollTop;
      // Moving the scroll while iOS rubber-bands would cut it short, so the next change settles it.
      if (top < 0) return;
      const now = startsNow(),
        before = [...starts].filter(([s]) => now.has(s)),
        held = before.find(([, at]) => at > top) ?? before.at(-1);
      starts = now;
      const by = held ? now.get(held[0])! - held[1] : 0;
      if (by) scroller.scrollTop = top + by;
    }
    lastTop = scroller.scrollTop;
  };
  const scrolled = (now: number) => {
    if (!live()) return;
    const left = scroller.scrollHeight - scroller.clientHeight - now;
    // Past either end is iOS's rubber-banding, not the reader leaving it.
    if (now < 0 || left < -1) return;
    if (left < 2) {
      atEnd = true;
      glide = false;
    } else if (now < lastTop || (!glide && now !== lastTop)) atEnd = glide = false;
    lastTop = now;
    setAway(!atEnd && left > 80);
    // The steps are measured once as the reader leaves the end, then only as one changes size.
    if (!atEnd && !starts.size) starts = startsNow();
  };
  // The list keeps its place in a phone's window; another trail opens at its newest step.
  let listTop = 0,
    opened: string | undefined;
  onSettled(() => {
    const keep = () => {
      if (listing() && ownsWindow("iterate:list") && !programmaticScroll()) listTop = scrollY;
    };
    addEventListener("scroll", keep, { passive: true });
    const stop = onScrollFrame(scroller, scrolled);
    const sizes = new ResizeObserver(() => {
      settle();
    });
    sizes.observe(content);
    sizes.observe(scroller);
    // A short trail rests at the foot of its pane, so a press holds the room above its steps too.
    press = watchPress(
      content,
      (held) => {
        top.style.height = "";
        if (held && atEnd) settle();
      },
      () => {
        const steps = top.nextElementSibling;
        if (steps)
          top.style.height = `${steps.getBoundingClientRect().top - top.getBoundingClientRect().top}px`;
      },
    );
    return () => {
      press?.stop();
      removeEventListener("scroll", keep);
      stop();
      sizes.disconnect();
    };
  });
  createEffect(
    () => [listing(), live(), trail()] as const,
    ([atList, on, ref], was) => {
      if (ref !== opened) {
        opened = ref;
        atEnd = true;
        glide = false;
        setAway(false);
      }
      // Only as the list comes back.
      if (atList && !was?.[0] && ownsWindow("iterate:list")) scrollTo(0, listTop);
      if (!on) return;
      const place = () => (atEnd ? settle() : live() && scroller.scrollTo(0, lastTop));
      place();
      // Again once the page has taken its size, which the window's scroll gives up as the list goes.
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
  // A trail settles in as it takes another's place, or the list's.
  createEffect(
    () => [trail(), listing()] as const,
    ([ref, atList], was) => {
      if (!was || atList || page() !== "iterate") return;
      if (ref !== was[0] || was[1]) fadeIn(content);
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
    () => (list.isSuccess ? list.data.pages.length : 0),
    () => {
      const near = new IntersectionObserver(
        ([e]) =>
          e?.isIntersecting &&
          list.hasNextPage &&
          !list.isFetchingNextPage &&
          void list.fetchNextPage(),
        { root: scroller, rootMargin: "800px 0px 0px 0px" },
      );
      near.observe(top);
      return () => near.disconnect();
    },
  );
  // Desktops type in the dock held open here; phones get the composer's drawer, with room for a whole prompt.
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
  const branch = (m: StoreMedia) => {
    openTrail(newTrailPath(m.id));
    // Once the trail has its place in history, for a phone's composer to close back to.
    setTimeout(compose);
  };
  /** A tile's menu: its own prompt's actions, then those it has everywhere. */
  // Its own ways to make from a picture sit after the create menus, as every item menu has them.
  const tileMenu = (m: StoreMedia): MenuItem[] =>
    actions.context(m, {
      href: openViewer.href(m, ids()),
      make:
        m.kind !== "image" || !m.prompt
          ? []
          : [
              {
                label: "Continue From Here",
                description: ABOUT.fork,
                icon: <Icon of={GitBranch} />,
                onSelect: () => branch(m),
              },
              {
                label: "Edit Prompt",
                description: ABOUT.rewrite,
                icon: <Icon of={Pencil} />,
                onSelect: () => edit(m.prompt),
              },
              ...(writer()
                ? [
                    {
                      label: "Vary",
                      description: ABOUT.vary,
                      icon: <Icon of={Shuffle} />,
                      onSelect: () => vary(m.prompt),
                    },
                  ]
                : []),
            ],
    });
  const source = (ref?: string) => {
    const t = ref && trails().find((t) => t.ref === ref);
    return t ? { name: t.name, href: trailPath(t.ref) } : undefined;
  };
  const at = (e: Event) =>
    cachedMedia(Number((e.target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id));
  // One list until its items change, as the links to them are written once for each list.
  const ids = createMemo(() => steps().flatMap((s) => s.items.map((m) => m.id)), {
    equals: (a, b) => a.join() === b.join(),
  });
  return (
    <div class="flex h-full touch-pan-y">
      <Show when={wide() || listing()}>
        <aside
          aria-label="Iterate"
          class="flex min-w-0 flex-1 flex-col px-3 pt-2 max-lg:animate-view-enter pb-(--safe-bottom) lg:w-80 lg:flex-none lg:border-r lg:border-separator lg:py-3"
        >
          <TrailList trails={trails()} loading={loading()} />
        </aside>
      </Show>
      <div hidden={listing()} class="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <DetailHeader
          title={shown()?.name ?? "New Session"}
          back={
            <Button
              variant="ghost"
              class="-ml-3 shrink-0 lg:hidden"
              onClick={() =>
                leave(() => navigate("/iterate", { replace: true, scroll: false }), "fromIterates")
              }
            >
              <Icon of={ArrowLeft} />
              Iterate
            </Button>
          }
        >
          <Show when={shown()}>
            {(t) => (
              <Menu
                label="Iterate Actions"
                trigger={(p) => <MoreButton {...p} class="lg:-mr-2" />}
                items={trailMenu(t())}
              />
            )}
          </Show>
          <Show when={steps().length}>
            <NewTrail class="-mr-2 lg:hidden" />
          </Show>
        </DetailHeader>
        <div
          ref={scroller}
          data-anchored
          class="pane flex min-h-0 flex-1 flex-col [overflow-anchor:none]"
          style={{ "padding-bottom": `${room()}px`, "scroll-padding-bottom": `${room()}px` }}
        >
          <div ref={content} class="flex flex-1 flex-col">
            <div ref={top} class="shrink-0" />
            <Show
              when={steps().length}
              fallback={
                list.isPending ? <LoadingState label="Loading Iterate" /> : <Empty>No Steps</Empty>
              }
            >
              <ContextMenu class="mt-auto" items={() => (menuFor() ? tileMenu(menuFor()!) : [])}>
                <div
                  class="no-callout"
                  onClick={(e) => {
                    // A picture's Animate button opens its menu; the rest of the tile opens the picture.
                    if ((e.target as HTMLElement).closest("[data-animate]")) return;
                    const m = at(e);
                    if (m) follow(e, () => openViewer(m, ids()));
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
                        onBranch={branch}
                        onDelete={() => discard.step(s())}
                        source={source(s().source)}
                        actions={actions}
                        href={(m) => openViewer.href(m, ids())}
                      />
                    )}
                  </For>
                </div>
              </ContextMenu>
            </Show>
          </div>
        </div>
        <Show when={live() && away()}>
          <div
            class="pointer-events-none absolute inset-x-0 z-(--layer-raised) h-16 transform-gpu *:pointer-events-auto"
            style={{ bottom: `${room()}px` }}
          >
            <NewPill
              direction="down"
              label="Newest"
              onClick={() => {
                atEnd = true;
                glide = true;
                setAway(false);
                settle();
              }}
            />
          </div>
        </Show>
      </div>
    </div>
  );
}
