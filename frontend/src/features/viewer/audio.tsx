import { For, Show } from "solid-js";

import { mediaLabel } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { duration } from "../../lib/format";
import type { Model } from "../../queries/models";

/**
 * What a clip is, in place of a picture between the viewer's bars: its title, kind and length, then
 * the words it was made from (the text spoken or the lyrics), its style or instructions and voice.
 * Taps and swipes pass through it to the viewer; Details holds the full text to copy.
 */
export function AudioPanel(props: { item: StoreMedia; models?: Model[] }) {
  const music = () =>
    props.models?.find((m) => m.id === props.item.model)?.capabilities.audioKind === "music";
  const rows = () =>
    [
      [music() ? "Lyrics" : "Text", props.item.prompt],
      [music() ? "Style" : "Instructions", props.item.settings.instructions],
      ["Voice", props.item.settings.voice],
    ].filter((r): r is [string, string] => !!r[1]);
  return (
    <div class="pointer-events-none flex size-full flex-col items-center justify-center overflow-hidden px-6 text-center">
      <div class="flex max-w-xl min-w-0 flex-col items-center gap-4">
        <div>
          <h2 class="text-xl font-semibold">{mediaLabel(props.item)}</h2>
          <p class="text-sm opacity-60">
            {music() ? "Music" : "Speech"}
            <Show when={props.item.duration}>{(d) => ` · ${duration(d())}`}</Show>
          </p>
        </div>
        <For each={rows()} keyed={false}>
          {(r) => (
            <div>
              <h3 class="text-xs font-medium opacity-60">{r()[0]}</h3>
              <p class="line-clamp-6 whitespace-pre-line">{r()[1]}</p>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
