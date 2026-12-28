import { For, Show } from "solid-js";

import type { DreamProposal } from "../../api/types.gen";

/** What a suggested brief fixes and leaves open, with pictures it holds. */
export function About(props: { proposal: DreamProposal }) {
  return (
    <>
      <Show when={props.proposal.scope}>
        <p class="text-sm wrap-break-word">{props.proposal.scope}</p>
      </Show>
      <Show when={props.proposal.examples?.length}>
        <ul class="list-disc space-y-0.5 pl-5 text-sm wrap-break-word">
          <For each={props.proposal.examples}>{(e) => <li>{e}</li>}</For>
        </ul>
      </Show>
    </>
  );
}
