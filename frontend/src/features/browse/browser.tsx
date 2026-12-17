import { lazy, Loading, Match, Show, Switch } from "solid-js";

import { hasPlugin, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Screen } from "../../ui/screen";
import { Frame } from "./frame";
import { browsing, setBrowsing, viewing } from "./open";

const Reddit = lazy(() => import("./reddit"));
const Civitai = lazy(() => import("./civitai"));
const TITLES = { reddit: "Reddit", civitai: "Civitai" };

/**
 * Reddit or Civitai as a full page over all of Studio, Library and Settings included, keeping only
 * Studio's mark as the menu back to its pages. Closing returns to where it was opened from.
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
          address={`?${s()}`}
          onClose={() => setBrowsing(undefined)}
          // Above Library's and Settings' layer (60), below dialogs and popovers.
          class="z-[calc(var(--layer-overlay)+1)]!"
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
