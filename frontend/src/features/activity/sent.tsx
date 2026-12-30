import { createMemo, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreJob } from "../../api/types.gen";
import { strengthFirst } from "../../lib/values/format";
import { useLibraryItems } from "../../queries/library/library";
import { askedSize } from "../models/profile";

/** What a job was sent with (prompt, negative prompt, settings and references) and a plain failure note. */
export function Sent(props: { job: StoreJob }) {
  const loras = useLibraryItems(() => "loras");
  const loraNames = createMemo(() => new Map((loras.data ?? []).map((l) => [l.id, l.name])));
  const formatLora = (raw: string) => {
    const sep = raw.lastIndexOf(":");
    const id = sep > 0 ? raw.slice(0, sep) : raw;
    const strength = sep > 0 ? raw.slice(sep + 1) : "";
    const label = loraNames().get(id) ?? id;
    return strengthFirst(label, strength ? Number(strength) : undefined);
  };
  const settings = () => {
    const s = props.job.requestSummary ?? {};
    return [
      s.count && s.count > 1 && `${s.count} Images`,
      s.aspectRatio,
      // A cloud clip is made in the shape it names; the size beside it is for a local model it may move to.
      !(props.job.kind === "video" && s.aspectRatio) && s.size && askedSize(props.job.kind, s.size),
      s.seconds && `${s.seconds} s`,
      s.steps && `${s.steps} Steps`,
      s.seed && `Seed ${s.seed}`,
      ...(s.loras ?? []).map(formatLora),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <div class="mt-2 animate-rise space-y-1.5 rounded-md bg-default/60 p-3 text-xs">
      <p class="text-sm wrap-break-word text-foreground select-text">
        {props.job.prompt || "No prompt"}
      </p>
      <Show when={props.job.requestSummary?.negativePrompt}>
        {(n) => <p class="wrap-break-word text-muted select-text">Negative: {n()}</p>}
      </Show>
      <Show when={settings()}>
        <p class="wrap-break-word text-muted">{settings()}</p>
      </Show>
      <Show when={props.job.requestSummary?.references?.length}>
        <div class="flex flex-wrap gap-1.5 pt-1">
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
    </div>
  );
}
