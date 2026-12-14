import { Tabs } from "@kobalte/core/tabs";
import { useLocation, useNavigate } from "@solidjs/router";
import { Errored, For, Loading, Show } from "solid-js";

import { tapToTop } from "../../lib/taps";
import { useDreamCount } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { Mark } from "../../ui/mark";
import { dataTrue } from "../../ui/state";
import { Queue } from "../queue/queue";
import { AccountMenu } from "./account-menu";
import { setIndicator } from "./pager";
import { page, scrollers, scrollToTop, TABS, usePages } from "./pages";
import { preload } from "./preload";

/** The owner's top bar: logo, icon-only tabs with a sliding indicator, then the queue and the avatar menu. */
export function TopBar() {
  const location = useLocation();
  const navigate = useNavigate();
  const pages = usePages();
  const me = useMe();
  // The logo goes to Images, or scrolls Images to the top when it is already there.
  const home = () =>
    page() === "images" && location.pathname === "/images"
      ? scrollToTop("images")
      : navigate("/images");
  return (
    <header
      class="grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-1 px-(--page-inset) md:h-14"
      ref={tapToTop(() => scrollers.get(page()))}
    >
      <Button
        variant="ghost"
        onClick={home}
        aria-label="Studio"
        class="pointer-coarse:min-w-11 -ml-2.5 gap-1.5 justify-self-start px-2.5 text-foreground md:-ml-2 md:h-10 md:px-2"
      >
        {/* Below 340 px the tabs leave no room for the wordmark, so the S from the icon stands in. */}
        <Mark class="h-5 min-[340px]:hidden" />
        <span class="hidden text-lg font-semibold tracking-[-0.055em] min-[340px]:inline md:text-[1.625rem]">
          Studio<span class="text-brand">.</span>
        </span>
      </Button>
      <Tabs value={page()} onChange={(p) => navigate(`/${p}`)}>
        <div class={`tabs__list-container ${INSET}`}>
          <Tabs.List class="tabs__list relative isolate" data-orientation="horizontal">
            <span
              ref={setIndicator}
              class="tabs__indicator inset-y-(--nest-inset) start-(--nest-inset) h-auto w-11 max-[339px]:w-10 md:w-14"
            />
            <For each={pages()}>
              {(p) => (
                <Tabs.Trigger
                  value={p}
                  aria-label={TABS[p].label}
                  title={TABS[p].label}
                  data-selected={dataTrue(page() === p)}
                  onClick={() => page() === p && scrollToTop(p)}
                  onPointerEnter={() => preload(p)}
                  onFocus={() => preload(p)}
                  class="tabs__tab relative h-8! w-11 px-0 pointer-coarse:h-11! max-[339px]:w-10 md:w-14"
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
      <div class={`tabs__list-container flex justify-self-end p-(--nest-inset) ${INSET}`}>
        <Queue class={CELL} />
        <AccountMenu class={CELL} />
      </div>
    </header>
  );
}

/** The header pills sit their segments 2px inside on a phone, 4px on desktop. */
const INSET = "[--nest-inset:--spacing(0.5)] md:[--nest-inset:--spacing(1)]";

/** A control in the header's right-hand pill: a tab's height, with a muted icon like an unselected tab. */
const CELL =
  "relative h-8 w-10 px-0 pointer-coarse:h-11 pointer-coarse:w-11 text-muted hover:text-foreground aria-expanded:text-foreground";

/** Dream's cards ready and comparisons waiting, on its tab. */
function TabBadge() {
  const counts = useDreamCount();
  const count = () =>
    (["image", "video"] as const).reduce(
      (n, k) => n + (counts.data?.[k].ready ?? 0) + (counts.data?.[k].comparisons ?? 0),
      0,
    );
  return (
    <Loading fallback={null}>
      <Show when={count()}>{(n) => <CountBadge count={n()} />}</Show>
    </Loading>
  );
}
