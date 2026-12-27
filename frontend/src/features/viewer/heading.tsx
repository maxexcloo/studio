import { Show } from "solid-js";

import { mediaLabel } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { dayLabel, duration, stepsLabel, timeLabel } from "../../lib/format";
import { useLoraTitles } from "../../queries/library";
import type { Model } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { NameOrId } from "../../ui/stored-id";
import { ownSize } from "../composer/profile";
import { originName } from "../gallery/origins";
import { plainModelName } from "./facts";

/** Whether the item's pixel area matches its model's default size (within rounding across aspects). */
function isDefaultSize(m: StoreMedia, listed?: Model) {
  if (m.kind === "audio" || !m.width || !m.height) return true;
  const own = ownSize(listed?.capabilities);
  if (!own) return false;
  return Math.abs(m.width * m.height - own.pixels) / own.pixels <= 0.08;
}

/** Short date for the viewer header: Today, Yesterday, or "24 Dec" (without the weekday). */
function compactDay(t: number) {
  const day = dayLabel(t);
  return day === "Today" || day === "Yesterday" ? day : day.replace(/^[A-Za-z]+,\s*/, "");
}

/** Text that moves to the next line whole. */
const unbroken = (text: string) => text.replace(/\s/g, "\u00a0");

// Audio's size is its picture's, which says nothing about it; default steps and sizes stay in Details.
const meta = (m: StoreMedia, model: string, listed?: Model) => {
  const defaultSteps = listed?.capabilities.defaultSteps ?? listed?.capabilities.fixedSteps;
  const steps =
    m.settings.steps && m.settings.steps !== defaultSteps
      ? stepsLabel(m.settings.steps, model)
      : "";
  return [
    m.origin === "composer" ? "" : originName(m.origin),
    steps,
    isDefaultSize(m, listed) ? "" : `${m.width} × ${m.height}`,
    m.duration ? duration(m.duration) : "",
  ]
    .filter(Boolean)
    .map(unbroken)
    .join(" · ");
};

/**
 * The header's title and wrapping metadata line: the item's title (else its time), then its model
 * and active LoRAs leading before origin, non-default steps/size, duration and time so models and
 * LoRAs stay visible on phones.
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
  const loras = () =>
    (it().settings.loras ?? [])
      .map((l) => {
        const name = named(l.name, loraTitle(l.name), it().loraNames?.[l.name]);
        if (!name) return "";
        const w = l.strength != null ? Number(Number(l.strength).toFixed(2)) : undefined;
        return w !== undefined && !Number.isNaN(w) ? `${name} (${w})` : name;
      })
      .filter(Boolean);
  const time = () => `${timeLabel(it().createdAt)}, ${compactDay(it().createdAt)}`;
  const rest = () =>
    [
      ...loras(),
      meta(it(), model().name ?? model().id, model().listed),
      it().title || it().kind === "audio" ? unbroken(time()) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <p class="min-w-0 flex-1 px-3 text-sm leading-snug">
      <span class="block truncate font-medium">
        {it().title || (it().kind === "audio" ? mediaLabel(it()) : time())}
      </span>
      <span class="line-clamp-2 text-xs leading-snug wrap-break-word opacity-60 tabular-nums">
        <Show when={model().id} fallback={rest()}>
          <NameOrId name={model().name} id={model().id} />
          {rest() ? ` · ${rest()}` : ""}
        </Show>
      </span>
    </p>
  );
}
