import { Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { named } from "../../../data/models/models";
import { isAdmin, useMe } from "../../../queries/account/settings";
import { useLoraTitles } from "../../../queries/library/library";
import type { Model } from "../../../queries/models/models";
import { NameOrId } from "../../../ui/marks/stored-id";
import { headingParts, lorasBeside, mediaLoraNames, plainModelName } from "../../items/facts/facts";

/**
 * The header's first line and up to two fainter ones, each cut short where it doesn't fit: the
 * item's title, its model before origin, non-default steps, size and duration, then its active
 * LoRAs. An untitled picture or video leads with its model instead, and a comparison's side with what
 * sets it apart, as Dream's card does.
 */
export function Heading(props: {
  item: StoreMedia;
  models: Model[] | undefined;
  /** What the item's comparison calls it. */
  side?: string;
}) {
  const me = useMe();
  const loraTitle = useLoraTitles();
  const it = () => props.item;
  const model = () => {
    const id = it().model;
    const listed = props.models?.find((m) => m.id === id);
    const raw = listed ? listed.name : named(id, it().modelName);
    return { id, listed, name: raw && !isAdmin(me) ? plainModelName(raw) : raw };
  };
  const parts = () => headingParts(it(), model());
  const lead = () => props.side ?? parts().title;
  const loras = () => lorasBeside(props.side, mediaLoraNames(it(), loraTitle)).join(" · ");
  const modelName = () => <NameOrId name={model().name} id={model().id} />;
  return (
    <p class="min-w-0 flex-1 px-3 text-sm leading-snug">
      <span class="block truncate font-medium">
        <Show when={lead()} fallback={modelName()}>
          {lead()}
        </Show>
      </span>
      <span class="block truncate text-xs leading-snug opacity-60 tabular-nums">
        <Show when={lead() && model().id && model().name !== props.side} fallback={parts().meta}>
          {modelName()}
          {parts().meta ? ` · ${parts().meta}` : ""}
        </Show>
      </span>
      <Show when={loras()}>
        <span class="block truncate text-xs leading-snug opacity-60 tabular-nums">{loras()}</span>
      </Show>
    </p>
  );
}
