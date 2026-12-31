import { ChevronDown } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { StoreJob } from "../../../api/types.gen";
import { finished } from "../../../data/items/jobs";
import { shared } from "../../../queries/client/client";
import { same } from "../../../queries/jobs/job-batch";
import { useChatModels } from "../../../queries/models/assistant";
import { useModelName } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import type { PromptSteps } from "../../composer/draft/prompt-steps";
import { JobPromptHistory } from "../../viewer/details/prompt-history";

/** The chat models' names by ID, read once for every reply and card. */
const chatNames = shared(() => {
  const models = useChatModels();
  return createMemo(
    () => new Map((models.isSuccess ? (models.data ?? []) : []).map((m) => [m.id, m.name])),
  );
});

/** The names of text models, each once: a reply or prompt one began and another took over names both. */
export function useWriterNames() {
  const modelName = useModelName();
  return (models: string[]) =>
    [...new Set(models.map((id) => chatNames()().get(id) ?? modelName(id)))]
      .filter(Boolean)
      .join(" & ");
}

/** Where a call's prompt taken to the composer began. */
export const writtenBy = (prompt = "", writers: string[] = []): PromptSteps | undefined =>
  prompt.trim() ? [{ step: "written", model: writers.at(-1), prompt: prompt.trim() }] : undefined;

/** Who wrote a call's prompts, unfolding to the path each one took. */
export const Writers = (props: { models: string[]; jobs: StoreJob[] }) => (
  <Show when={props.models.length}>
    <Written models={props.models} jobs={props.jobs} />
  </Show>
);

function Written(props: { models: string[]; jobs: StoreJob[] }) {
  const names = useWriterNames();
  const who = createMemo(() => names(props.models));
  const [open, setOpen] = createSignal(false);
  const done = createMemo(() => props.jobs.filter(finished), { equals: same });
  return (
    <>
      <div class="flex min-h-8 items-center gap-2 text-xs text-muted">
        <Show when={who()}>
          {(who) => (
            <span class="min-w-0 truncate">
              {props.jobs.length > 1 ? "Prompts" : "Prompt"} by {who()}
            </span>
          )}
        </Show>
        <Show when={done().length}>
          <Button
            variant="ghost"
            size="sm"
            class="-my-1 -mr-3 ml-auto shrink-0"
            tone="muted"
            aria-expanded={open()}
            onClick={() => setOpen((o) => !o)}
          >
            Prompt History
            <Icon of={ChevronDown} class={["transition-transform", { "rotate-180": open() }]} />
          </Button>
        </Show>
      </div>
      <Show when={open()}>
        <div class="expand space-y-1.5">
          <For each={done()} keyed={(j) => j.id}>
            {(job, i) => (
              <JobPromptHistory
                job={job()}
                title={done().length > 1 ? job().title || `Prompt ${i() + 1}` : ""}
              />
            )}
          </For>
        </div>
      </Show>
    </>
  );
}
