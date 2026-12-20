import { lazy, Loading, Match, Show, Switch } from "solid-js";

import { desktop } from "../../lib/viewport";
import { hasPlugin, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Screen } from "../../ui/screen";
import { Frame } from "./frame";
import { browsing, setBrowsing, viewing } from "./open";

import "./browse.css";

const Reddit = lazy(() => import("./reddit"));
const Civitai = lazy(() => import("./civitai"));
const TITLES = { reddit: "Reddit", civitai: "Civitai" };

/**
 * Reddit or Civitai as a full page over all of Studio, Library and Settings included, keeping only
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
  return (
    <Show when={source()}>
      {(s) => (
        <Screen
          label="Browse"
          modal={!viewing()}
          preventScroll={desktop()}
          address={`?${s()}`}
          onClose={() => setBrowsing(undefined)}
          // Above Library's and Settings' layer (60), below dialogs and popovers.
          // A phone's bars are fixed within it, which moving it would shift, so there it only fades.
          class="browse max-md:animate-[fade_var(--duration-base)_var(--ease-out)]! z-[calc(var(--layer-overlay)+1)]! max-md:relative! max-md:min-h-dvh max-md:pt-0!"
        >
          <Loading
            fallback={
              <Frame>
                <LoadingState label={`Loading ${TITLES[s()]}`} />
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
