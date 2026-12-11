import { X } from "lucide";
import { lazy, Loading, Match, Show, Switch } from "solid-js";

import { desktop } from "../../lib/viewport";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { Screen } from "../../ui/screen";
import { Segmented } from "../../ui/segmented";
import { browsing, setBrowsing, viewing, type Source } from "./open";

const Reddit = lazy(() => import("./reddit"));
const Civitai = lazy(() => import("./civitai"));
const TITLES = { reddit: "Reddit", civitai: "Civitai" };

/** Reddit and Civitai over the current page: a large modal on desktop, a full-screen layer on phones. */
export function Browser() {
  const me = useMe();
  const close = () => setBrowsing(undefined);
  const sources = () =>
    (["reddit", "civitai"] as Source[])
      .filter((id) => hasPlugin(me, id))
      .map((id) => ({
        value: id,
        label: TITLES[id],
      }));
  // Each source hides with its plugin; one that is off never opens.
  const open = () => sources().some((o) => o.value === browsing());
  const body = () => (
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="flex items-center gap-3 px-4 pb-3 md:px-6">
        <Segmented
          label="Source"
          value={browsing()!}
          onChange={(v: Source) => setBrowsing(v)}
          options={sources()}
        />
      </div>
      <Loading fallback={<LoadingState label={`Loading ${TITLES[browsing()!]}`} />}>
        <Switch>
          <Match when={browsing() === "reddit"}>
            <Reddit />
          </Match>
          <Match when={browsing() === "civitai"}>
            <Civitai />
          </Match>
        </Switch>
      </Loading>
    </div>
  );
  return (
    <Show when={open()}>
      <Show
        when={desktop()}
        fallback={
          <Screen
            label="Browse"
            modal={!viewing()}
            onClose={close}
            class="z-30! animate-[rise_var(--duration-sheet)_var(--ease-out)]"
          >
            <div class="flex items-center justify-between px-4 py-2">
              <h2 class="text-lg font-semibold">Browse</h2>
              <Button variant="ghost" label="Close" onClick={close}>
                <Icon of={X} />
              </Button>
            </div>
            {body()}
          </Screen>
        }
      >
        <Modal
          open
          modal={!viewing()}
          onOpenChange={(o) => !o && close()}
          title="Browse"
          class="h-[min(56rem,100%)] w-[min(72rem,calc(100vw-5rem))]"
        >
          {body()}
        </Modal>
      </Show>
    </Show>
  );
}
