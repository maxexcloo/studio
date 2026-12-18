import { For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreJob } from "../../api/types.gen";

/** What a job was sent with (prompt, negative prompt, settings and references) and any error as reported. */
export function Sent(props: { job: StoreJob }) {
  const settings = () => {
    const s = props.job.requestSummary ?? {};
    return [
      s.count && s.count > 1 && `${s.count} Images`,
      s.aspectRatio,
      s.size?.replace("x", "×"),
      s.seconds && `${s.seconds} s`,
      s.steps && `${s.steps} Steps`,
      s.seed && `Seed ${s.seed}`,
      ...(s.loras ?? []),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <div class="mt-2 space-y-1.5 rounded-md bg-default/60 p-3 text-xs">
      <p class="text-sm text-foreground select-text">{props.job.prompt || "No prompt"}</p>
      <Show when={props.job.requestSummary?.negativePrompt}>
        {(n) => <p class="text-muted select-text">Negative: {n()}</p>}
      </Show>
      <Show when={settings()}>
        <p class="text-muted">{settings()}</p>
      </Show>
      <Show when={props.job.requestSummary?.references?.length}>
        <div class="flex gap-1.5 pt-1">
          <For each={props.job.requestSummary?.references}>
            {(id) => (
              <img
                src={thumbUrl({ id })}
                alt={`Reference ${id}`}
                class="size-10 rounded-sm object-cover"
              />
            )}
          </For>
        </div>
      </Show>
      <Show when={props.job.error}>
        {(error) => <p class="text-muted select-text">{error()}</p>}
      </Show>
    </div>
  );
}
