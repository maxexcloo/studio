import { Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { named } from "../../../data/models/models";
import { isAdmin, useMe } from "../../../queries/account/settings";
import { useLoraTitles } from "../../../queries/library/library";
import type { Model } from "../../../queries/models/models";
import { NameOrId } from "../../../ui/marks/stored-id";
import { headingParts, mediaLoraNames, plainModelName } from "../../items/facts/facts";

/**
 * The header's first line and up to two fainter ones, each cut short where it doesn't fit: the
 * item's title, its model before origin, non-default steps, size and duration, then its active
 * LoRAs. An untitled picture or video leads with its model instead.
 */
export function Heading(props: { item: StoreMedia; models: Model[] | undefined }) {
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
  const loras = () => mediaLoraNames(it(), loraTitle).join(" · ");
  const modelName = () => <NameOrId name={model().name} id={model().id} />;
  return (
    <p class="min-w-0 flex-1 px-3 text-sm leading-snug">
      <span class="block truncate font-medium">
        <Show when={parts().title} fallback={modelName()}>
          {parts().title}
        </Show>
      </span>
      <span class="block truncate text-xs leading-snug opacity-60 tabular-nums">
        <Show when={parts().title && model().id} fallback={parts().meta}>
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
