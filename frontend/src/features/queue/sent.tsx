import { createMemo, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreJob } from "../../api/types.gen";
import { modelName as readable } from "../../data/models";
import { useLibraryItems } from "../../queries/library";
import { failure } from "./model";

/** What a job was sent with (prompt, negative prompt, settings and references) and a plain failure note. */
export function Sent(props: { job: StoreJob }) {
  const loras = useLibraryItems(() => "loras");
  const loraNames = createMemo(() => new Map((loras.data ?? []).map((l) => [l.id, l.name])));
  const formatLora = (raw: string) => {
    const sep = raw.lastIndexOf(":");
    const id = sep > 0 ? raw.slice(0, sep) : raw;
    const strength = sep > 0 ? raw.slice(sep + 1) : "";
    const label = loraNames().get(id) ?? readable(id);
    return strength ? `${label} (${strength})` : label;
  };
  const settings = () => {
    const s = props.job.requestSummary ?? {};
    return [
      s.count && s.count > 1 && `${s.count} Images`,
      s.aspectRatio,
      s.size?.replace("x", "×"),
      s.seconds && `${s.seconds} s`,
      s.steps && `${s.steps} Steps`,
      s.seed && `Seed ${s.seed}`,
      ...(s.loras ?? []).map(formatLora),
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
        <p class="text-muted">{failure(props.job)}</p>
      </Show>
    </div>
  );
}
