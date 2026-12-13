import { CircleAlert, Sparkles } from "lucide";
import { Errored, Loading, Show } from "solid-js";

import { useChatTools } from "../../queries/chat";
import { modelName, useModels } from "../../queries/models";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Results } from "./results";
import { toolOutcome, toolTitle } from "./tools";

/** One tool call in a reply: its name and the models its runs use, then its results once its reply arrives. */
export function Tool(props: { chat: string; name: string; result?: string }) {
  const tools = useChatTools();
  const models = useModels();
  const outcome = () => toolOutcome(props.result);
  const title = () =>
    (tools.isSuccess ? tools.data?.[props.name]?.title : undefined) ?? toolTitle(props.name);
  const detail = () =>
    outcome()
      .models.map((m) => modelName(models.isSuccess ? models.data : undefined, m))
      .join(", ");
  return (
    <div class="w-fit max-w-full min-w-0 space-y-2 rounded-lg border border-border bg-surface p-3">
      <p class="flex min-w-0 items-center gap-2 text-sm font-medium">
        <Show when={props.result !== undefined} fallback={<Spinner />}>
          <Icon
            of={outcome().error ? CircleAlert : Sparkles}
            class={["size-4 shrink-0", outcome().error ? "text-danger" : "text-muted"]}
          />
        </Show>
        <span class="shrink-0">{title()}</span>
        <Show when={outcome().error ?? detail()}>
          {(text) => (
            <span
              class={[
                "min-w-0 truncate font-normal",
                outcome().error ? "text-danger" : "text-muted",
              ]}
            >
              {text()}
            </span>
          )}
        </Show>
      </p>
      <Show when={outcome().media.length || outcome().jobs.length}>
        <Errored fallback={null}>
          <Loading fallback={null}>
            <Results chat={props.chat} media={outcome().media} jobs={outcome().jobs} />
          </Loading>
        </Errored>
      </Show>
    </div>
  );
}
