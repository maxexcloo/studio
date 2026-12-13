import { Tabs } from "@kobalte/core/tabs";
import { useLocation, useNavigate } from "@solidjs/router";
import { Errored, For, Loading, Show } from "solid-js";

import { tapToTop } from "../../lib/taps";
import { useDreamCount } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { dataTrue } from "../../ui/state";
import { Queue } from "../queue/queue";
import { AccountMenu } from "./account-menu";
import { setIndicator } from "./pager";
import { page, scrollers, scrollToTop, TABS, usePages, type Page } from "./pages";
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
      <button
        onClick={home}
        aria-label="Studio"
        class="button button--ghost pointer-coarse:min-w-11 -ml-2.5 gap-1.5 justify-self-start px-2.5 text-foreground md:-ml-2 md:h-10 md:px-2"
      >
        {/* Below 340 px the tabs leave no room for the wordmark, so the S from the icon stands in. */}
        <svg viewBox="16 16 36 32" class="h-5 min-[340px]:hidden" aria-hidden="true">
          <path
            fill="currentColor"
            d="M29.63 48Q25.82 48 23.05 46.66Q20.28 45.33 18.71 42.93Q17.13 40.54 16.89 37.33L22.58 37.02Q22.85 39 23.73 40.38Q24.61 41.76 26.1 42.46Q27.59 43.17 29.72 43.17Q31.53 43.17 32.8 42.72Q34.06 42.27 34.73 41.38Q35.4 40.5 35.4 39.2Q35.4 38.02 34.84 37.11Q34.27 36.2 32.67 35.45Q31.07 34.69 27.94 33.96Q24.14 33.07 21.85 31.97Q19.56 30.86 18.53 29.21Q17.5 27.55 17.5 25.06Q17.5 22.37 18.83 20.33Q20.15 18.29 22.63 17.14Q25.1 16 28.54 16Q32.2 16 34.75 17.32Q37.31 18.63 38.77 20.92Q40.24 23.2 40.57 26.16L34.91 26.45Q34.72 24.77 33.92 23.51Q33.12 22.24 31.76 21.54Q30.4 20.83 28.46 20.83Q26.02 20.83 24.62 21.94Q23.21 23.05 23.21 24.85Q23.21 26.08 23.81 26.9Q24.41 27.71 25.9 28.31Q27.4 28.91 30.13 29.54Q34.24 30.42 36.65 31.75Q39.07 33.07 40.09 34.85Q41.11 36.62 41.11 38.91Q41.11 41.7 39.69 43.75Q38.26 45.8 35.68 46.9Q33.11 48 29.63 48Z"
          />
          <circle cx="48" cy="44" r="4" fill="var(--brand)" />
        </svg>
        <span class="hidden text-lg font-semibold tracking-[-0.055em] min-[340px]:inline md:text-[1.625rem]">
          Studio<span class="text-brand">.</span>
        </span>
      </button>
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
  "button button--ghost button--icon-only relative h-8 w-10 px-0 pointer-coarse:h-11 pointer-coarse:w-11 text-muted hover:text-foreground aria-expanded:text-foreground";

/** Dream's cards ready on its tab and comparisons waiting on Images'. */
function TabBadge(props: { page: Page }) {
  const counts = useDreamCount();
  const count = () =>
    props.page === "dream"
      ? (counts.data?.image.ready ?? 0) + (counts.data?.video.ready ?? 0)
      : (counts.data?.image.comparisons ?? 0) + (counts.data?.video.comparisons ?? 0);
  return (
    <Loading fallback={null}>
      <Show when={count()}>{(n) => <CountBadge count={n()} />}</Show>
    </Loading>
  );
}
