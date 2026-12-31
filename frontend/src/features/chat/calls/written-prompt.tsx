import { createMemo, Errored, Loading, Show } from "solid-js";

import { str } from "../../../app/tools/words";
import { useAppNavigate } from "../../../lib/history/navigate";
import { isRecord } from "../../../lib/values/is-record";
import { ready } from "../../../queries/client/client";
import { useModels } from "../../../queries/models/models";
import { composeDraft } from "../../composer/draft/draft";
import { SuggestedLoras } from "../../composer/loras/suggested-loras";
import { useLoraStrength } from "./queries";
import { writtenBy } from "./writers";

const parsed = (json?: string) => {
  try {
    const value: unknown = JSON.parse(json ?? "");
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
};

/** Under a prompt Chat wrote, the LoRAs that suit it: one opens the prompt in the composer with it. */
export function WrittenPrompt(props: { arguments?: string; result: string; writers?: string[] }) {
  const navigate = useAppNavigate();
  const models = useModels();
  const strengthOf = useLoraStrength();
  const written = createMemo(() => {
    const value = parsed(props.result),
      model = str(parsed(props.arguments).generation_model);
    const kind = ready(models)?.find((m) => m.id === model)?.capabilities.kind;
    const prompt = str(value.text);
    return prompt && (kind === "image" || kind === "video")
      ? { kind, model, prompt, negative: str(value.negative) }
      : undefined;
  });
  return (
    <Errored fallback={null}>
      <Loading fallback={null}>
        <Show when={written()}>
          {(w) => (
            <SuggestedLoras
              model={w().model}
              prompt={w().prompt}
              onPick={(lora) => {
                const { kind, ...made } = w();
                composeDraft(kind, {
                  ...made,
                  history: writtenBy(made.prompt, props.writers),
                  loras: [
                    {
                      name: lora.name,
                      strength: lora.strength ?? strengthOf(lora.name),
                      enabled: true,
                    },
                  ],
                });
                navigate("/create");
              }}
            />
          )}
        </Show>
      </Loading>
    </Errored>
  );
}
