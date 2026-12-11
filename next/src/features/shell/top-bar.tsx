import { Tabs } from "@kobalte/core/tabs";
import { useLocation, useNavigate } from "@solidjs/router";
import { Errored, For, Loading, Show } from "solid-js";

import { badge } from "../../lib/format";
import { useDreamCount } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { Icon } from "../../ui/icon";
import { dataTrue } from "../../ui/state";
import { Queue } from "../queue/queue";
import { AccountMenu } from "./account-menu";
import { setIndicator } from "./pager";
import { page, scrollToTop, TABS, usePages, type Page } from "./pages";
import { preload } from "./preload";

/** The owner's top bar: logo, icon-only tabs with a sliding indicator, the queue and the avatar menu. */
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
      class="grid h-13 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-1 px-(--page-inset) md:h-14"
      // A tap on the header's empty space scrolls the page to the top, as on iOS.
      onClick={(e) => {
        if (e.target === e.currentTarget) scrollToTop(page());
      }}
    >
      <div class="flex items-center">
        <button
          onClick={home}
          aria-label="Studio"
          class="button button--ghost button--md button--icon-only -ml-2.5 w-auto! gap-1.5 px-2.5! text-foreground md:-ml-2 md:px-2!"
        >
          <svg viewBox="0 0 24 24" class="size-6" aria-hidden="true">
            <circle cx="12" cy="12" r="10" fill="currentColor" />
            <circle cx="12" cy="12" r="4.5" fill="var(--brand)" />
          </svg>
          <span class="text-base font-semibold tracking-tight text-foreground md:text-xl">
            Studio
          </span>
        </button>
        <Queue />
      </div>
      <Tabs value={page()} onChange={(p) => navigate(`/${p}`)}>
        <div class="tabs__list-container">
          <Tabs.List class="tabs__list relative isolate" data-orientation="horizontal">
            <span
              ref={setIndicator}
              class="tabs__indicator inset-y-1 start-1 h-auto w-11 md:w-14"
            />
            <For each={pages()}>
              {(p) => (
                <Tabs.Trigger
                  value={p}
                  aria-label={TABS[p].label}
                  title={TABS[p].label}
                  data-selected={dataTrue(page() === p)}
                  onPointerEnter={() => preload(p)}
                  onFocus={() => preload(p)}
                  class="tabs__tab relative w-11 px-0 md:w-14"
                >
                  <Icon of={TABS[p].icon} class="size-5" />
                  <Show when={(p === "dream" || p === "images") && hasPlugin(me, "dream")}>
                    <Errored fallback={null}>
                      <TabBadge page={p} />
                    </Errored>
                  </Show>
                </Tabs.Trigger>
              )}
            </For>
          </Tabs.List>
        </div>
      </Tabs>
      <div class="-mr-2 flex items-center justify-end">
        <AccountMenu />
      </div>
    </header>
  );
}

/** Dream's cards ready on its tab and comparisons waiting on Images'. */
function TabBadge(props: { page: Page }) {
  const counts = useDreamCount();
  const count = () =>
    props.page === "dream"
      ? (counts.data?.image.ready ?? 0) + (counts.data?.video.ready ?? 0)
      : (counts.data?.image.comparisons ?? 0) + (counts.data?.video.comparisons ?? 0);
  return (
    <Loading fallback={null}>
      <Show when={count()}>
        {(n) => (
          <span
            aria-hidden="true"
            class="absolute top-0.5 right-0.5 min-w-4 rounded-full bg-foreground px-1 text-xs leading-4 font-semibold text-background tabular-nums md:right-2"
          >
            {badge(n())}
          </span>
        )}
      </Show>
    </Loading>
  );
}
