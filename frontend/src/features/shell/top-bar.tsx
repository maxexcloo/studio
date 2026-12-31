import { useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { ChevronDown } from "lucide";
import { Errored, For, Loading, Match, onSettled, Show, Switch } from "solid-js";

import { useBrowseItems } from "../../app/browse/browse-entries";
import { browsing, setBrowsing } from "../../app/browse/browsing";
import { CivitaiLogo, CivitaiMark, RedditLogo, RedditMark } from "../../app/browse/site-marks";
import {
  choices,
  kindAt,
  narrowedWithEntry,
  setTransient,
  showAll,
  transient,
} from "../../app/gallery/gallery-state";
import { setHandover } from "../../app/openers/handover";
import { iteratePath } from "../../app/openers/trails";
import {
  indicator,
  page,
  type Page,
  resets,
  scrollers,
  scrollToTop,
  setLeaving,
  TABS,
  usePages,
} from "../../app/pages/pages";
import { tapToTop } from "../../lib/gestures/taps";
import { follow } from "../../lib/history/link";
import { withKeys } from "../../lib/keys/shortcuts";
import { reducedMotion } from "../../lib/screen/motion";
import { desktop, touchOnly, wide } from "../../lib/screen/viewport";
import { scrollsOnStatusTap } from "../../lib/scroll/status-tap";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { Button, CountBadge } from "../../ui/buttons/button";
import { NAV_TAB, NAV_TAB_CROWDED, NavPill } from "../../ui/buttons/tab-indicator";
import { closeScreen } from "../../ui/layers/screen";
import { Icon } from "../../ui/marks/icon";
import { Mark } from "../../ui/marks/studio-mark";
import { Menu, type MenuItem } from "../../ui/menus/menu";
import { NoticeSlot } from "../../ui/notices/notice-slot";
import { Activity } from "../activity/activity";
import { chatAtList, shown as shownChat } from "../chat/conversation/current";
import { useDreamCount } from "../dream/queries/deck";
import { filtersChanged } from "../gallery/filters/defaults";
import { AccountMenu } from "./account-menu";
import { preload } from "./preload";

/** The owner's top bar: Studio's mark, icon-only tabs centred in the window, then Activity and the avatar. */
export function TopBar() {
  const location = useLocation();
  const navigate = useNavigate();
  const pages = usePages();
  const me = useMe();
  // Six tabs leave a phone no room to centre them: they narrow and sit between the mark and the
  // buttons, and below 390 px the mark gives way, never Account. Each is as wide as it is tall, so the
  // selected one is a circle.
  const crowded = () => pages().length > 5;
  const size = () => (crowded() ? NAV_TAB_CROWDED : NAV_TAB);
  onSettled(() => scrollsOnStatusTap(() => scrollers.get(page())));
  const pageTarget = (p: Page) => {
    if (p === "iterate") return iteratePath();
    return p === "chat" && !desktop() && !chatAtList() && shownChat()
      ? `/chat/${shownChat()}`
      : `/${p}`;
  };
  const go = (p: Page) => {
    // On touch screens the page slides away as a swipe would take it.
    if (touchOnly && !reducedMotion.matches)
      setLeaving({ page: page(), path: location.pathname, top: scrollY });
    navigate(pageTarget(p), { scroll: false });
  };
  // Tapping the active tab closes any overlay or returns to that tab's default subpage; once there, scrolls to top.
  const onActiveTab = (p: Page) => {
    const onPage =
      location.pathname === `/${p}` ||
      ((p === "chat" || p === "dream" || p === "iterate") &&
        location.pathname.startsWith(`/${p}/`));
    if (!onPage) {
      navigate(`/${p}`, { scroll: false });
      return;
    }
    if (p === "chat" || p === "iterate") {
      if (!wide() && location.pathname !== `/${p}`) {
        if (p === "chat") setHandover(undefined);
        navigate(`/${p}`, { scroll: false });
        return;
      }
      scrollToTop(p);
      return;
    }
    const kind = kindAt(`/${p}`);
    if (kind) {
      const c = choices(kind);
      const t = transient(kind);
      if (
        c.view !== "all" ||
        c.sort !== "newest" ||
        c.q !== "" ||
        filtersChanged(kind) > 0 ||
        narrowedWithEntry(kind)
      ) {
        showAll(kind, { sort: "newest" });
        setTransient(kind, {});
        scrollToTop(p);
        return;
      }
      if (t.jump) setTransient(kind, {});
    } else if (resets.get(p)?.()) {
      scrollToTop(p);
      return;
    }
    scrollToTop(p);
  };
  return (
    <Bar class="shell-top frosted" crowded={crowded()} ref={tapToTop(() => scrollers.get(page()))}>
      {/* Keeps the pill to its tabs where its column is wider. Each tab links to its page (`follow`). */}
      <NavPill
        label="Pages"
        index={pages().indexOf(page())}
        crowded={crowded()}
        indicatorRef={(el) => (indicator.el = el)}
      >
        <For each={pages()}>
          {(p) => (
            <a
              href={pageTarget(p)}
              onClick={(e) => follow(e, () => (p === page() ? onActiveTab(p) : go(p)))}
              aria-label={TABS[p].label}
              title={withKeys(TABS[p].label, String(pages().indexOf(p) + 1))}
              aria-current={p === page() ? "page" : undefined}
              data-selected={p === page() ? "" : undefined}
              draggable="false"
              onPointerEnter={() => preload(p)}
              onFocus={() => preload(p)}
              class={`tabs__tab relative shrink-0 px-0 ${size()}`}
            >
              <Icon of={TABS[p].icon} class="size-5" />
              <Show when={p === "dream" && hasPlugin(me, "dream")}>
                <Errored fallback={null}>
                  <TabBadge />
                </Errored>
              </Show>
            </a>
          )}
        </For>
      </NavPill>
    </Bar>
  );
}

/**
 * Studio's top bar, which Civitai and Reddit share: the site's mark at the left, `children` (the
 * tabs) centred in the window, then Activity and the account.
 */
export function Bar(props: {
  crowded?: boolean;
  class?: string;
  ref?: (el: HTMLElement) => void;
  children?: JSX.Element;
}) {
  return (
    <header
      class={[
        "grid h-[3.75rem] shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-1 px-3 [--spacing-11:44px] [--spacing:4px] max-[389px]:px-2 max-[359px]:gap-0.5 max-[359px]:px-1 md:px-4",
        // A phone's notification takes all but the last column's buttons.
        "has-[>[role=status]]:grid-cols-[1fr_auto]",
        { "max-[499px]:grid-cols-[auto_1fr_auto] max-[499px]:gap-0.5": props.crowded },
        props.class,
      ]}
      ref={(el) => props.ref?.(el)}
    >
      <NoticeSlot class="col-start-1 col-end-[-2]">
        <Wordmark crowded={props.crowded} />
        {props.children}
      </NoticeSlot>
      <div class="col-end-[-1] flex items-center justify-self-end">
        <Activity class={CELL} />
        <AccountMenu class={CELL} />
      </div>
    </header>
  );
}

/** A round header button beside the pill, with a muted icon like an unselected tab. */
// Already 44px on touch, so without the tap layer `touch-target` adds: a tap in the bar's gap beside
// one stays the bar's.
const CELL =
  "relative size-10 px-0 [--field-radius:9999px] after:content-none pointer-coarse:size-11 text-muted hover:text-foreground aria-expanded:text-foreground";

const WORDMARK =
  "text-[1.4375rem] leading-none font-[750] tracking-[-0.03em] whitespace-nowrap font-stretch-[112%]";

/**
 * The logo of the site in view, Studio, Civitai or Reddit, opens the switch between them; while no
 * outside browser runs it goes to Images (scrolling it to the top there).
 */
export function Wordmark(props: { crowded?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const browse = useBrowseItems();
  const home = () =>
    page() === "images" && location.pathname === "/images"
      ? scrollToTop("images")
      : navigate("/images", { scroll: false });
  const items = (): MenuItem[] => [
    {
      label: "Studio",
      logo: <span class={WORDMARK}>Studio.</span>,
      checked: !browsing(),
      onSelect: () => (browsing() ? closeScreen(() => setBrowsing(undefined)) : home()),
    },
    ...browse({ logos: true }).map((item) => ({
      ...item,
      section: undefined,
      description: undefined,
      checked: item.label.toLowerCase() === browsing(),
    })),
  ];
  const site = () => ({ civitai: "Civitai", reddit: "Reddit", "": "Studio" })[browsing() ?? ""];
  const button = (trigger: object, menu = false) => (
    <Button
      {...trigger}
      variant="ghost"
      aria-label={site()}
      title={menu ? "Switch Site" : undefined}
      class={[
        "-ml-2 shrink-0 gap-1 justify-self-start px-2 text-foreground pointer-coarse:min-w-11 md:h-10",
        // Six tabs at their least width leave the narrowest phones no room; Import and Library open Browse there.
        { "max-[389px]:hidden": props.crowded },
      ]}
    >
      {/* The site's full logo on desktop, both browsers' as wide so switching between them keeps the
      search in place; phones keep the mark alone, in a box taking the room Studio's own mark takes. */}
      <Show
        when={desktop()}
        fallback={
          <span class="-mx-0.5 flex w-5 justify-center">
            <Switch fallback={<Mark class="h-5" />}>
              <Match when={browsing() === "civitai"}>
                <CivitaiMark />
              </Match>
              <Match when={browsing() === "reddit"}>
                <RedditMark />
              </Match>
            </Switch>
          </span>
        }
      >
        <Switch fallback={<span class={WORDMARK}>Studio.</span>}>
          <Match when={browsing() === "civitai"}>
            {/* Wrapped, as the button pulls its own icons in at the sides. */}
            <span class="w-28 shrink-0">
              <CivitaiLogo class="block h-6 w-full" />
            </span>
          </Match>
          <Match when={browsing() === "reddit"}>
            <RedditLogo class="w-28 shrink-0" />
          </Match>
        </Switch>
      </Show>
      <Show when={menu}>
        <Icon of={ChevronDown} class="-ml-0.5 size-3.5 text-muted" />
      </Show>
    </Button>
  );
  return (
    <Show
      when={browse().length}
      fallback={button({
        as: "a",
        href: "/images",
        onClick: (e: MouseEvent) => follow(e, home),
      })}
    >
      <Menu
        label="Switch To"
        placement="bottom-start"
        trigger={(p) => button(p, true)}
        items={items()}
      />
    </Show>
  );
}

/** Dream's cards ready, on its tab. */
function TabBadge() {
  const counts = useDreamCount();
  const count = () =>
    (["image", "video"] as const).reduce((n, k) => n + (counts.data?.[k].ready ?? 0), 0);
  return (
    <Loading fallback={null}>
      <Show when={count()}>{(n) => <CountBadge count={n()} />}</Show>
    </Loading>
  );
}
