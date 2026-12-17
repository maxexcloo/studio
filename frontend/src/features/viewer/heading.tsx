import { Show } from "solid-js";

import { mediaLabel } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { dayLabel, duration, stepsLabel, timeLabel } from "../../lib/format";
import { modelName } from "../../queries/models";
import { ORIGINS, useOriginThread } from "./origin";
import { useRunPosition } from "./strip";

// Audio's size is its picture's, which says nothing about it.
const meta = (m: StoreMedia, models: Parameters<typeof modelName>[0]) => {
  const model = m.model ? modelName(models, m.model) : "";
  return [
    model,
    stepsLabel(m.settings.steps, model),
    m.kind === "audio" ? "" : `${m.width}×${m.height}`,
    m.duration ? duration(m.duration) : "",
  ]
    .filter(Boolean)
    .join(" · ");
};

/**
 * The header's one line: the item's title (else its time), origin, model and size, truncating.
 */
export function Heading(props: { item: StoreMedia; models: Parameters<typeof modelName>[0] }) {
  const it = () => props.item;
  const thread = useOriginThread();
  const origin = () => (it().origin === "composer" ? "" : (ORIGINS[it().origin] ?? ""));
  return (
    <p class="flex min-w-0 flex-1 px-3 text-sm">
      <span class="min-w-0 flex-1 truncate">
        <span class="font-medium">
          {it().title ||
            (it().kind === "audio"
              ? mediaLabel(it())
              : `${timeLabel(it().createdAt)}, ${dayLabel(it().createdAt)}`)}
        </span>
        <span class="opacity-60">
          <Show when={origin()}>
            {" · "}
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
          {meta(it(), props.models) && ` · ${meta(it(), props.models)}`}
        </span>
      </span>
    </p>
  );
}

/** The item's place in its run or the list, beside the title, which a notification doesn't replace. */
export function Position(props: { item: StoreMedia; position: string }) {
  const runPosition = useRunPosition(() => props.item);
  return (
    <span
      role="status"
      aria-label="Current Result"
      class="shrink-0 px-1 text-xs opacity-60 tabular-nums"
    >
      {runPosition() ?? props.position}
    </span>
  );
}
