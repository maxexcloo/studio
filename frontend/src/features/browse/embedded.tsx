import { For, Show } from "solid-js";

import type { MediaAIMetadata } from "../../api/types.gen";
import { DetailSection } from "../../ui/detail-section";
import { Facts } from "../../ui/row";

/** What an image's embedded generation metadata says: its prompt, negative prompt, tool, model and seed. */
export function Embedded(props: { metadata?: MediaAIMetadata | null }) {
  return (
    <Show when={props.metadata}>
      {(m) => (
        <div class="text-sm">
          <For
            each={[
              ["Prompt", m().prompt],
              ["Negative Prompt", m().negative],
            ]}
          >
            {([title, text]) => (
              <Show when={text}>
                <DetailSection title={title} copy={{ text: text!, label: `Copy ${title}` }}>
                  <p>{text}</p>
                </DetailSection>
              </Show>
            )}
          </For>
          <div class="tabular-nums">
            <Facts
              rows={[
                ["Made With", m().tool],
                ["Model", m().model],
                ["Seed", m().seed],
              ]}
            />
          </div>
        </div>
      )}
    </Show>
  );
}
