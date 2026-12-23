import { Show } from "solid-js";

import { mediaLabel } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { dayLabel, duration, stepsLabel, timeLabel } from "../../lib/format";
import type { Model } from "../../queries/models";
import { NameOrId } from "../../ui/stored-id";
import { originName } from "../gallery/origins";
import { useRunPosition } from "./strip";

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
  const it = () => props.item;
  const model = () => {
    const id = it().model;
    const listed = props.models?.find((m) => m.id === id);
    return { id, name: listed ? listed.name : named(id, it().modelName) };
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

/** The item's place in its run or the list, beside the title, which a notification doesn't replace. */
export function Position(props: { item: StoreMedia; position: string }) {
  const runPosition = useRunPosition(() => props.item);
  const place = () => runPosition() ?? props.position;
  return (
    // A lone item has no place to tell.
    <Show when={place() !== "1 / 1"}>
      <span
        role="status"
        aria-label="Current Result"
        class="shrink-0 px-1 text-xs opacity-60 tabular-nums"
      >
        {place()}
      </span>
    </Show>
  );
}
