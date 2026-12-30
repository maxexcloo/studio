import { useBeforeLeave } from "@solidjs/router";
import { createEffect, lazy, Loading, Match, Show, Switch } from "solid-js";

import { browsing, places, setBrowsing, SOURCES, viewing } from "../../app/browse/browsing";
import { useReopen } from "../../lib/history/back";
import { useShortcuts } from "../../lib/keys/shortcuts";
import { desktop } from "../../lib/screen/viewport";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { Screen } from "../../ui/layers/screen";
import { LoadingState } from "../../ui/marks/empty";
import { Frame } from "../browse/frame";

import "../browse/browse.css";

const Reddit = lazy(() => import("../reddit/reddit"));
const Civitai = lazy(() => import("../civitai/civitai"));

const BrowseKeys = () => {
  useShortcuts("Browse", []);
  return null;
};

/**
 * Reddit or Civitai as a full page over all of Studio, Settings and Administration included, keeping only
 * Studio's mark as the menu back to it. Closing returns to where it was opened from. A phone scrolls
 * it with the window.
 */
export function Browser() {
  const me = useMe();
  // Each source hides with its plugin; one that is off never opens.
  const source = () => {
    const s = browsing();
    return s && hasPlugin(me, s) ? s : undefined;
  };
  createEffect(
    () => !!source(),
    (open) => {
      document.documentElement.toggleAttribute("data-browse", open);
      return () => document.documentElement.removeAttribute("data-browse");
    },
  );
  // Studio's own actions that open another page, such as the composer, leave Browse for it; the
  // pages beneath only replace their address, which keeps it.
  useBeforeLeave((e) => !e.options?.replace && browsing() && setBrowsing(undefined));
  // Back from that page opens the source it left again without wiping in-memory trail or filters.
  let last: ReturnType<typeof source>;
  useReopen(
    () => !!(last = source() ?? last) && !!source(),
    () => last && setBrowsing(last),
  );
  return (
    <Show when={source()}>
      {(s) => (
        <Screen
          label="Browse"
          modal={!viewing()}
          preventScroll={desktop()}
          address={`/browse/${s()}${places()[s()] ?? ""}`}
          onClose={() => setBrowsing(undefined)}
          // Above Settings' and Administration's layer (60), below dialogs and popovers.
          // A phone's bars are fixed within it, which moving it would shift, so there it only fades.
          class="browse max-md:animate-[fade_var(--duration-base)_var(--ease-out)]! z-(--layer-browse)! max-md:relative! max-md:min-h-dvh max-md:pt-0!"
        >
          <BrowseKeys />
          <Loading
            fallback={
              <Frame>
                <LoadingState label={`Loading ${SOURCES[s()]}`} />
              </Frame>
            }
          >
            <Switch>
              <Match when={s() === "reddit"}>
                <Reddit />
              </Match>
              <Match when={s() === "civitai"}>
                <Civitai />
              </Match>
            </Switch>
          </Loading>
        </Screen>
      )}
    </Show>
  );
}
