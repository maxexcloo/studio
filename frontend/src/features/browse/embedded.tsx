import { For, Show } from "solid-js";

import type { MediaAIMetadata } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";

/** What an image's embedded generation metadata says: its prompt, negative prompt, tool, model and seed. */
export function Embedded(props: { metadata?: MediaAIMetadata | null }) {
  return (
    <Show when={props.metadata}>
      {(m) => (
        <div class="flex flex-col gap-3 text-sm">
          <For
            each={[
              ["Prompt", m().prompt],
              ["Negative Prompt", m().negative],
            ]}
          >
            {([title, text]) => (
              <Show when={text}>
                <div>
                  <p class="mb-1 flex items-center justify-between text-xs text-muted">
                    {title}
                    <button type="button" class="hover:text-foreground" onClick={() => copy(text!)}>
                      Copy
                    </button>
                  </p>
                  <p>{text}</p>
                </div>
              </Show>
            )}
          </For>
          <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 tabular-nums">
            <dt class="text-muted">Made With</dt>
            <dd>{m().tool}</dd>
            <Show when={m().model}>
              <dt class="text-muted">Model</dt>
              <dd>{m().model}</dd>
            </Show>
            <Show when={m().seed}>
              <dt class="text-muted">Seed</dt>
              <dd>{m().seed}</dd>
            </Show>
          </dl>
        </div>
      )}
    </Show>
  );
}
