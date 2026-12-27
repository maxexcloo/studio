import { Show } from "solid-js";

import { mediaLabel } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { dayLabel, duration, stepsLabel, timeLabel } from "../../lib/format";
import { useLoraTitles } from "../../queries/library";
import type { Model } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { NameOrId } from "../../ui/stored-id";
import { originName } from "../gallery/origins";
import { plainModelName } from "./facts";

// Audio's size is its picture's, which says nothing about it.
const meta = (m: StoreMedia, model: string) =>
  [
    m.origin === "composer" ? "" : originName(m.origin),
    stepsLabel(m.settings.steps, model),
    m.kind === "audio" ? "" : `${m.width} × ${m.height}`,
    m.duration ? duration(m.duration) : "",
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * The header's title and wrapping metadata line: the item's title (else its time), then its model
 * and active LoRAs leading before origin, size, duration and time so models and LoRAs stay visible
 * on phones.
 */
export function Heading(props: { item: StoreMedia; models: Model[] | undefined }) {
  const me = useMe();
  const loraTitle = useLoraTitles();
  const it = () => props.item;
  const model = () => {
    const id = it().model;
    const listed = props.models?.find((m) => m.id === id);
    const raw = listed ? listed.name : named(id, it().modelName);
    return { id, name: raw && !isAdmin(me) ? plainModelName(raw) : raw };
  };
  const loras = () =>
    (it().settings.loras ?? [])
      .map((l) => {
        const name = named(l.name, loraTitle(l.name), it().loraNames?.[l.name]);
        if (!name) return "";
        const w = l.strength != null ? Number(Number(l.strength).toFixed(2)) : undefined;
        return w !== undefined && !Number.isNaN(w) ? `${name} (${w})` : name;
      })
      .filter(Boolean);
  const time = () => `${timeLabel(it().createdAt)}, ${dayLabel(it().createdAt)}`;
  const rest = () =>
    [
      ...loras(),
      meta(it(), model().name ?? model().id),
      it().title || it().kind === "audio" ? time() : "",
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <p class="min-w-0 flex-1 px-3 text-sm">
      <span class="block truncate font-medium">
        {it().title || (it().kind === "audio" ? mediaLabel(it()) : time())}
      </span>
      <span class="line-clamp-2 text-xs leading-tight wrap-break-word opacity-60 tabular-nums">
        <Show when={model().id} fallback={rest()}>
          <NameOrId name={model().name} id={model().id} />
          {rest() ? ` · ${rest()}` : ""}
        </Show>
      </span>
    </p>
  );
}
