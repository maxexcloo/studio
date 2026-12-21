import { Tabs } from "@kobalte/core/tabs";
import { useLocation, useNavigate } from "@solidjs/router";
import { ChevronDown } from "lucide";
import { Errored, For, Loading, onSettled, Show } from "solid-js";

import { scrollsOnStatusTap } from "../../lib/status-tap";
import { tapToTop } from "../../lib/taps";
import { desktop, touchOnly, wide } from "../../lib/viewport";
import { useDreamCount } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { reducedMotion } from "../../theme/motion";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { Mark } from "../../ui/mark";
import { Menu, type MenuItem } from "../../ui/menu";
import { NoticeSlot } from "../../ui/notice-slot";
import { useBrowseItems } from "../browse/entries";
import { browsing, setBrowsing } from "../browse/open";
import { chatAtList, shown as shownChat } from "../chat/current";
import { setHandover } from "../chat/links";
import { choices, choose, kindAt, setTransient, transient } from "../gallery/state";
import { listing as listingTrail, setBrowsing as setBrowsingTrails } from "../iterate/trail";
import { Queue } from "../queue/queue";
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

/** The owner's top bar: Studio's mark, icon-only tabs centred in the window, then the queue and the avatar. */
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
      : "size-9.5 pointer-coarse:size-11 pointer-coarse:max-[359px]:size-9";
  onSettled(() => scrollsOnStatusTap(() => scrollers.get(page())));
  // The page a press began on: a mouse changes page as it presses, before the click.
  let pressed: Page | undefined;
  const pageTarget = (p: Page) =>
    p === "chat" && !desktop() && !chatAtList() && shownChat() ? `/chat/${shownChat()}` : `/${p}`;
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
        setBrowsingTrails(true);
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
    <header
      class={[
        "shell-top grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-1 frosted px-3 max-[389px]:px-2 max-[359px]:gap-0.5 max-[359px]:px-1 md:px-4",
        { "max-[499px]:grid-cols-[auto_1fr_auto] max-[499px]:gap-0.5": crowded() },
      ]}
      ref={tapToTop(() => scrollers.get(page()))}
    >
      <NoticeSlot class="col-span-2">
        <Wordmark crowded={crowded()} />
        {/* Keeps the pill to its tabs where its column is wider. */}
        <Tabs
          class="justify-self-center"
          value={page()}
          onChange={(p) => {
            if (p === page()) return;
            // On touch screens the page slides away as a swipe would take it.
            if (touchOnly && !reducedMotion.matches)
              setLeaving({ page: page(), path: location.pathname, top: scrollY });
            navigate(pageTarget(p as Page), { scroll: false });
          }}
        >
          <div class={`tabs__list-container ${PILL}`}>
            <Tabs.List class="tabs__list" data-orientation="horizontal">
              <span
                ref={(el) => (indicator.el = el)}
                class={`tabs__indicator transition-transform duration-(--duration-settle) ease-(--ease-spring) top-(--nest-inset) start-(--nest-inset) ${size()}`}
                style={{ transform: `translateX(${pages().indexOf(page()) * 100}%)` }}
              />
              <For each={pages()}>
                {(p) => (
                  <Tabs.Trigger
                    value={p}
                    aria-label={TABS[p].label}
                    title={TABS[p].label}
                    onPointerDown={() => (pressed = page())}
                    onClick={() => pressed === p && onActiveTab(p)}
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
                  </Tabs.Trigger>
                )}
              </For>
            </Tabs.List>
          </div>
        </Tabs>
      </NoticeSlot>
      <div class="flex items-center justify-self-end">
        <Queue class={CELL} />
        <AccountMenu class={CELL} />
      </div>
    </header>
  );
}

/** The tab pill: round, its segments 3px inside. */
const PILL = "[--nest-inset:3px] [--nest-radius:9999px]";

/** A round header button beside the pill, with a muted icon like an unselected tab. */
const CELL =
  "relative size-10 px-0 [--field-radius:9999px] pointer-coarse:size-11 text-muted hover:text-foreground aria-expanded:text-foreground";

/** What each place in the mark's menu holds. */
const ABOUT: Record<string, string> = {
  Civitai: "Models, LoRAs & images",
  Reddit: "Posts & media",
};

/**
 * Studio's mark, the same on Studio, Civitai and Reddit, opens the switch between them; while no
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
      icon: <Mark class="icon shrink-0" />,
      description: "Your images, videos & chats",
      checked: !browsing(),
      onSelect: () => (browsing() ? setBrowsing(undefined) : home()),
    },
    ...browse().map((item) => ({
      ...item,
      description: ABOUT[item.label],
      section: undefined,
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
        // Six tabs at their least width leave the narrowest phones no room; Account's menu has Browse.
        { "max-[389px]:hidden": props.crowded },
      ]}
    >
      {/* The full wordmark on desktop; phones keep the S from the icon beside the tabs. */}
      <Show when={desktop()} fallback={<Mark class="h-5" />}>
        <span class="text-[1.4375rem] leading-none font-[750] tracking-[-0.03em] whitespace-nowrap font-stretch-[112%]">
          Studio.
        </span>
      </Show>
      <Show when={menu}>
        <Icon of={ChevronDown} class="-ml-0.5 size-3.5 text-muted" />
      </Show>
    </Button>
  );
  return (
    <Show when={browse().length} fallback={button({ onClick: home })}>
      <Menu
        label="Switch To"
        placement="bottom-start"
        wide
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
