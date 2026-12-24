import { useLocation, useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { ChevronDown } from "lucide";
import { children, Errored, For, Loading, Match, onSettled, Show, Switch } from "solid-js";

import { setHandover } from "../../lib/handover";
import { follow } from "../../lib/link";
import { withKeys } from "../../lib/shortcuts";
import { scrollsOnStatusTap } from "../../lib/status-tap";
import { tapToTop } from "../../lib/taps";
import { desktop, touchOnly, wide } from "../../lib/viewport";
import { useDreamCount } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { reducedMotion } from "../../theme/motion";
import { CivitaiLogo, CivitaiMark, RedditLogo, RedditMark } from "../../ui/brand-marks";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { Mark } from "../../ui/mark";
import { Menu, type MenuItem } from "../../ui/menu";
import { NoticeSlot } from "../../ui/notice-slot";
import { closeScreen } from "../../ui/screen";
import { Activity } from "../activity/activity";
import { useBrowseItems } from "../browse/entries";
import { browsing, setBrowsing } from "../browse/open";
import { chatAtList, shown as shownChat } from "../chat/current";
import { choices, choose, kindAt, setTransient, transient } from "../gallery/state";
import { listing as listingTrail, showList as showTrails } from "../iterate/trail";
import { AccountMenu } from "./account-menu";
import {
  indicator,
  page,
  type Page,
  scrollers,
  scrollToTop,
  setLeaving,
  TABS,
  usePages,
} from "./pages";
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
  const size = () =>
    crowded()
      ? "size-9.5 pointer-coarse:size-11 pointer-coarse:max-[499px]:size-10 pointer-coarse:max-[359px]:size-9"
      : TAB;
  onSettled(() => scrollsOnStatusTap(() => scrollers.get(page())));
  const pageTarget = (p: Page) =>
    p === "chat" && !desktop() && !chatAtList() && shownChat() ? `/chat/${shownChat()}` : `/${p}`;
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
      ((p === "chat" || p === "dream") && location.pathname.startsWith(`/${p}/`));
    if (!onPage) {
      navigate(`/${p}`, { scroll: false });
      return;
    }
    if (p === "chat") {
      if (!wide() && location.pathname !== "/chat") {
        setHandover(undefined);
        navigate("/chat", { scroll: false });
        return;
      }
      scrollToTop(p);
      return;
    }
    if (p === "iterate") {
      if (!wide() && !listingTrail()) {
        showTrails();
        return;
      }
      scrollToTop(p);
      return;
    }
    const kind = kindAt(`/${p}`);
    if (kind) {
      const c = choices(kind);
      const t = transient(kind);
      if (c.view !== "all" || Object.values(t).some(Boolean)) {
        choose(kind, { view: "all" });
        setTransient(kind, {});
        return;
      }
    }
    scrollToTop(p);
  };
  return (
    <Bar class="shell-top frosted" crowded={crowded()} ref={tapToTop(() => scrollers.get(page()))}>
      {/* Keeps the pill to its tabs where its column is wider. Each tab links to its page (`follow`). */}
      <nav aria-label="Pages" class="justify-self-center">
        <div class={`tabs__list-container ${PILL}`}>
          <div class="tabs__list" data-orientation="horizontal">
            <span
              ref={(el) => (indicator.el = el)}
              class={`tabs__indicator transition-transform duration-(--duration-settle) ease-(--ease-spring) top-(--nest-inset) start-(--nest-inset) ${size()}`}
              style={{
                transform: `translateX(${pages().indexOf(page()) * 100}%)`,
              }}
            />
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
          </div>
        </div>
      </nav>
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
  const tabs = children(() => props.children);
  return (
    <header
      class={[
        "grid h-[3.75rem] shrink-0 items-center gap-1 px-3 [--spacing-11:44px] [--spacing:4px] max-[389px]:px-2 max-[359px]:gap-0.5 max-[359px]:px-1 md:px-4",
        // Without tabs to centre, a notification takes all but the last column's buttons.
        tabs() ? "grid-cols-[1fr_auto_1fr]" : "grid-cols-[1fr_auto]",
        { "max-[499px]:grid-cols-[auto_1fr_auto] max-[499px]:gap-0.5": props.crowded },
        props.class,
      ]}
      ref={(el) => props.ref?.(el)}
    >
      <NoticeSlot class="col-start-1 col-end-[-2]">
        <Wordmark crowded={props.crowded} />
        {tabs()}
      </NoticeSlot>
      <div class="col-end-[-1] flex items-center justify-self-end">
        <Activity class={CELL} />
        <AccountMenu class={CELL} />
      </div>
    </header>
  );
}

/** A tab, as wide as it is tall, so the selected one is a circle. */
export const TAB = "size-9.5 pointer-coarse:size-11 pointer-coarse:max-[359px]:size-9";

/** The tab pill: round, its segments 3px inside. */
export const PILL = "[--nest-inset:3px] [--nest-radius:9999px]";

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
  const button = (trigger: object, menu = false) => (
    <Button
      {...trigger}
      variant="ghost"
      aria-label="Studio"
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
