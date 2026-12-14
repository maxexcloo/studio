import { Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { dayLabel, duration, stepsLabel, timeLabel } from "../../lib/format";
import { modelName } from "../../queries/models";
import { ORIGINS, useOriginThread } from "./origin";
import { runPosition } from "./strip";

const meta = (m: StoreMedia, models: Parameters<typeof modelName>[0]) =>
  [
    m.model && modelName(models, m.model),
    stepsLabel(m.settings.steps, m.model ? modelName(models, m.model) : ""),
    `${m.width}×${m.height}`,
    m.duration ? duration(m.duration) : "",
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * The item's title, time, origin, model and place in the list: in the header's pill, or atop the
 * desktop Details panel, which lists the model and settings itself.
 */
export function Heading(props: {
  item: StoreMedia;
  list: StoreMedia[];
  /** "3 / 804" for screen readers, as React announces it. */
  position: string;
  models: Parameters<typeof modelName>[0];
  panel?: boolean;
}) {
  const it = () => props.item;
  const thread = useOriginThread();
  const origin = () => (it().origin === "composer" ? "" : (ORIGINS[it().origin] ?? ""));
  return (
    <div class="flex min-h-12 min-w-0 flex-1 flex-col justify-center px-3">
      <Show when={!props.panel}>
        <p class="truncate text-sm font-medium">
          {it().title}
          <span class="font-normal opacity-60">
            {it().title ? " · " : ""}
            {timeLabel(it().createdAt)}, {dayLabel(it().createdAt)}
          </span>
        </p>
      </Show>
      <p
        class={[
          "flex gap-2 tabular-nums",
          props.panel ? "text-sm text-muted" : "text-xs opacity-60",
        ]}
      >
        <span class="min-w-0 flex-1 truncate">
          <Show when={props.panel}>
            {timeLabel(it().createdAt)}, {dayLabel(it().createdAt)}
            {origin() ? " · " : ""}
          </Show>
          <Show when={origin()}>
            <Show when={thread(it())} fallback={origin()}>
              {(t) => (
                <Show
                  when={t().href}
                  fallback={
                    // An inline link to the thread it came from, in the text it runs in.
                    // oxlint-disable-next-line studio/no-raw-control
                    <button
                      type="button"
                      title={t().label}
                      class="underline underline-offset-2"
                      onClick={() => t().open?.()}
                    >
                      {origin()}
                    </button>
                  }
                >
                  <a
                    href={t().href}
                    target="_blank"
                    rel="noreferrer"
                    title={t().label}
                    class="underline underline-offset-2"
                  >
                    {origin()}
                  </a>
                </Show>
              )}
            </Show>
          </Show>
          <Show when={!props.panel}>
            {origin() ? " · " : ""}
            {meta(it(), props.models)}
          </Show>
        </span>
        <span role="status" aria-label="Current Result" class="shrink-0">
          {runPosition(props.list, it()) ?? props.position}
        </span>
      </p>
    </div>
  );
}
