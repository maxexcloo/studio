import { Tabs } from "@kobalte/core/tabs";
import { useLocation, useNavigate } from "@solidjs/router";
import { ChevronDown } from "lucide";
import { Errored, For, Loading, onSettled, Show } from "solid-js";

import { scrollsOnStatusTap } from "../../lib/status-tap";
import { tapToTop } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { useDreamCount } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { Mark } from "../../ui/mark";
import { Menu, type MenuItem } from "../../ui/menu";
import { NoticeSlot } from "../../ui/notice-slot";
import { useBrowseItems } from "../browse/entries";
import { Queue } from "../queue/queue";
import { AccountMenu } from "./account-menu";
import { indicator, page, type Page, scrollers, scrollToTop, TABS, usePages } from "./pages";
import { preload } from "./preload";

/** The owner's top bar: the wordmark, icon-only tabs centred in the window, then the queue and the avatar. */
export function TopBar() {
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
  return (
    <header
      class={[
        "shell-top grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-1 bg-(--surface-translucent) px-3 backdrop-blur-(--blur-surface) max-[389px]:px-2 max-[359px]:gap-0.5 max-[359px]:px-1 md:px-4",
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
          onChange={(p) => navigate(`/${p}`, { scroll: false })}
        >
          <div class={`tabs__list-container ${PILL}`}>
            <Tabs.List class="tabs__list relative isolate" data-orientation="horizontal">
              <span
                ref={(el) => (indicator.el = el)}
                class={`tabs__indicator transition-transform duration-(--duration-sheet) ease-out motion-reduce:transition-none top-(--nest-inset) start-(--nest-inset) ${size()}`}
                style={{ transform: `translateX(${pages().indexOf(page()) * 100}%)` }}
              />
              <For each={pages()}>
                {(p) => (
                  <Tabs.Trigger
                    value={p}
                    aria-label={TABS[p].label}
                    title={TABS[p].label}
                    onPointerDown={() => (pressed = page())}
                    onClick={() => pressed === p && scrollToTop(p)}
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

/**
 * "Studio." opens the outside browsers, or goes to Images (scrolling it to the top there) while none
 * runs. The full-page browser gives it `items`, its way back to Studio's pages.
 */
export function Wordmark(props: { items?: MenuItem[]; crowded?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const browse = useBrowseItems();
  const home = () =>
    page() === "images" && location.pathname === "/images"
      ? scrollToTop("images")
      : navigate("/images", { scroll: false });
  // The wordmark's own menu needs no heading.
  const items = () => props.items ?? browse().map((item) => ({ ...item, section: undefined }));
  const button = (trigger: object, menu = false) => (
    <Button
      {...trigger}
      variant="ghost"
      aria-label="Studio"
      // A phone has no room beside the tabs for the caret.
      menu={menu && desktop()}
      class={[
        "-ml-2 shrink-0 gap-1 justify-self-start px-2 text-foreground pointer-coarse:min-w-11 md:h-10",
        { "max-[389px]:hidden": props.crowded },
      ]}
    >
      {/* Below 430 px (500 px beside six tabs) the tabs leave no room for the wordmark, so the S from the icon stands in. */}
      <Mark class={`h-5 ${props.crowded ? "min-[500px]:hidden" : "min-[430px]:hidden"}`} />
      <span
        class={[
          "hidden text-[1.4375rem] font-[750] tracking-[-0.03em] font-stretch-[112%]",
          props.crowded ? "min-[500px]:inline" : "min-[430px]:inline",
        ]}
      >
        Studio.
      </span>
      <Show when={menu && !desktop()}>
        <Icon of={ChevronDown} class="-ml-0.5 size-3.5 text-muted" />
      </Show>
    </Button>
  );
  return (
    <Show when={items().length} fallback={button({ onClick: home })}>
      <Menu
        label={props.items ? "Studio" : "Browse"}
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
