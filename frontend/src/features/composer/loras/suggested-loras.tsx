import { useQuery } from "@tanstack/solid-query";
import { Layers, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { AssistantDraft } from "../../../api/types.gen";
import { assistantKeys } from "../../../data/prompts/assistant";
import { useMe } from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import { gated } from "../../../queries/client/gate";
import { useLoras, useLoraTitle } from "../../../queries/library/library";
import { askAssistant, useAssistantModel } from "../../../queries/models/assistant";
import { useModels } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";

/**
 * LoRAs that suit a prompt Studio wrote outside the composer, each a small button: nothing shows
 * while they are looked for, where none suit or once dismissed.
 */
export function SuggestedLoras(props: {
  /** The model the prompt was written for. */
  model: string;
  prompt: string;
  onPick: (lora: { name: string; strength?: number }) => void;
}) {
  const me = useMe();
  const models = useModels();
  const writer = useAssistantModel();
  const titleOf = useLoraTitle();
  const [dismissed, setDismissed] = createSignal(false);
  const allowed = () =>
    !!me.data?.access.features?.promptAssistant &&
    me.data.access.features.loras !== false &&
    !!ready(models)?.find((m) => m.id === props.model)?.capabilities.loras;
  const fits = useLoras(
    () => (allowed() ? props.model : undefined),
    () => allowed(),
  );
  const usable = () => (ready(fits) ?? []).filter((l) => !l.hidden && !l.unreviewed);
  // Asked once for each prompt, however often its card shows again.
  const picks = useQuery(() => {
    const body = {
      action: "loras",
      model: writer(),
      generationModel: props.model,
      prompt: props.prompt,
    };
    return {
      ...gated(
        {
          queryKey: assistantKeys.suitedLoras(props.model, props.prompt),
          queryFn: ({ signal }: { signal: AbortSignal }): Promise<AssistantDraft> =>
            askAssistant(body, signal),
        },
        !!body.model && usable().length > 0,
        {} as AssistantDraft,
      ),
      retry: false,
      staleTime: Infinity,
    };
  });
  const shown = () => {
    const names = new Set(usable().map((l) => l.name));
    return (ready(picks)?.loras ?? []).filter((p) => names.has(p.name));
  };
  return (
    <Show when={!dismissed() && shown().length > 0}>
      <div
        role="group"
        aria-label="Prompt Suggestions"
        class="flex flex-wrap items-center gap-1.5 text-xs text-muted"
      >
        <For each={shown()} keyed={(l) => l.name}>
          {(l) => (
            <Button
              size="sm"
              variant="tertiary"
              title={l().reason || `Open in Composer with ${titleOf(l().name)}.`}
              onClick={() => props.onPick(l())}
              class="h-6! max-w-full gap-1 px-2 text-xs"
            >
              <Icon of={Layers} class="size-3.5!" />
              <span class="truncate">{titleOf(l().name)}</span>
            </Button>
          )}
        </For>
        <Button
          variant="ghost"
          size="sm"
          label="Dismiss Suggestions"
          tone="muted"
          onClick={() => setDismissed(true)}
          class="-my-1 -mr-2 ml-auto h-6! w-6!"
        >
          <Icon of={X} class="size-3.5!" />
        </Button>
      </div>
    </Show>
  );
}
