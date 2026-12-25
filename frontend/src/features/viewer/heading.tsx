import { Show } from "solid-js";

import { mediaLabel } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { dayLabel, duration, stepsLabel, timeLabel } from "../../lib/format";
import type { Model } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { NameOrId } from "../../ui/stored-id";
import { originName } from "../gallery/origins";
import { plainModelName } from "./facts";

// Audio's size is its picture's, which says nothing about it.
const meta = (m: StoreMedia, model: string) =>
  [
    stepsLabel(m.settings.steps, model),
    m.kind === "audio" ? "" : `${m.width} × ${m.height}`,
    m.duration ? duration(m.duration) : "",
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * The header's two lines, each truncating: the item's title (else its time), then its origin, model
 * and size, which the time leads under a title or a sound's name.
 */
export function Heading(props: { item: StoreMedia; models: Model[] | undefined }) {
  const me = useMe();
  const it = () => props.item;
  const model = () => {
    const id = it().model;
    const listed = props.models?.find((m) => m.id === id);
    const raw = listed ? listed.name : named(id, it().modelName);
    return { id, name: raw && !isAdmin(me) ? plainModelName(raw) : raw };
  };
  const time = () => `${timeLabel(it().createdAt)}, ${dayLabel(it().createdAt)}`;
  const before = () =>
    [
      it().title || it().kind === "audio" ? time() : "",
      it().origin === "composer" ? "" : originName(it().origin),
    ]
      .filter(Boolean)
      .join(" · ");
  const after = () => meta(it(), model().name ?? model().id);
  return (
    <p class="min-w-0 flex-1 px-3 text-sm">
      <span class="block truncate font-medium">
        {it().title || (it().kind === "audio" ? mediaLabel(it()) : time())}
      </span>
      <span class="block truncate text-xs opacity-60 tabular-nums">
        {before()}
        <Show when={model().id} fallback={before() && after() ? ` · ${after()}` : after()}>
          {before() ? " · " : ""}
          <NameOrId name={model().name} id={model().id} />
          {after() ? ` · ${after()}` : ""}
        </Show>
      </span>
    </p>
  );
}
