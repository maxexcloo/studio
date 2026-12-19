import { For, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { hasPlugin, useMe } from "../../queries/settings";
import { CivitaiMark, RedditMark } from "../../ui/brand-marks";
import { Button } from "../../ui/button";
import { browsing, setBrowsing, type Source } from "./open";

const SOURCES = [
  { source: "civitai", label: "Civitai", mark: () => <CivitaiMark /> },
  { source: "reddit", label: "Reddit", mark: () => <RedditMark /> },
] as const satisfies { source: Source; label: string; mark: unknown }[];

/** One press between the outside browsers, beside the mark that leads back to Studio; phones use the mark's menu. */
export function SourceSwitch() {
  const me = useMe();
  const on = () => SOURCES.filter((s) => hasPlugin(me, s.source));
  return (
    <Show when={desktop() && on().length > 1}>
      <nav aria-label="Browse" class="flex shrink-0 items-center gap-1">
        <For each={on()} keyed={(s) => s.source}>
          {(s) => (
            <Button
              variant={browsing() === s().source ? "secondary" : "ghost"}
              aria-current={browsing() === s().source ? "page" : undefined}
              label={s().label}
              onClick={() => setBrowsing(s().source)}
            >
              {s().mark()}
            </Button>
          )}
        </For>
      </nav>
    </Show>
  );
}
