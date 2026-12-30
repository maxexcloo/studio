import { useQuery } from "@tanstack/solid-query";
import { createMemo, For, Show } from "solid-js";

import type { StoreJob, StorePromptStep } from "../../../api/types.gen";
import { queries } from "../../../data/cache/queries";
import { finished } from "../../../data/items/jobs";
import { count } from "../../../lib/values/format";
import { ready } from "../../../queries/client/client";
import { useDetail } from "../../../queries/media/media";
import { CopyButton } from "../../../ui/notices/copy-button";
import { DetailSection } from "../../../ui/rows/detail-section";
import { LongText, Words } from "../../../ui/text/long-text";
import { promptSteps } from "./prompt-steps";

const COPY =
  "-my-1 -mr-2 opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100";

/** One field's words after a step, those it changed marked against what they were. */
function Text(props: {
  label: string;
  name?: string;
  before: string;
  after: string;
  /** Shows the words alone, not against those before. */
  whole: boolean;
  of: unknown;
}) {
  return (
    <div class="mt-0.5 flex items-start justify-between gap-2">
      <LongText of={props.of} class={props.name ? "text-muted" : undefined}>
        <Show when={props.name}>
          <span class="text-foreground">{props.name}: </span>
        </Show>
        <span class="whitespace-pre-line">
          <Show when={!props.whole} fallback={props.after}>
            <Words before={props.before} after={props.after} />
          </Show>
        </span>
      </LongText>
      <Show when={props.after}>
        <CopyButton text={props.after} label={props.label} class={COPY} />
      </Show>
    </div>
  );
}

/**
 * The path a prompt took: where its words began, each change to them with who made it, and what was
 * sent to which model. None shows for a prompt that ran just as it was typed.
 */
export function PromptHistory(props: {
  steps: StorePromptStep[] | undefined;
  /** What it is of, such as an item's ID: another one's long words start folded. */
  of: unknown;
  /** Its heading; an empty one leaves it unfolded beneath what already names it. */
  title?: string;
  open?: boolean;
}) {
  const steps = createMemo(() => promptSteps(props.steps ?? []));
  const last = () => steps().at(-1)?.step.prompt;
  return (
    <Show when={steps().length}>
      <DetailSection
        collapsible
        defaultOpen={!!props.open}
        title={props.title ?? "Prompt History"}
        summary={count(steps().length, "Step")}
        copy={
          last() && props.title !== "" ? { text: last()!, label: "Copy Sent Prompt" } : undefined
        }
      >
        <ol class="divide-y divide-separator/40">
          <For each={steps()} keyed={false}>
            {(s, i) => (
              <li class="py-2 first:pt-0 last:pb-0">
                <div class="flex items-start justify-between gap-2">
                  <p class="min-w-0 flex-1 text-xs wrap-break-word">
                    <span class="font-medium">{s().name}</span>
                    <Show when={s().detail}>
                      <span class="block text-muted">{s().detail}</span>
                    </Show>
                  </p>
                  {/* Words the step left as they were aren't repeated, only copied. */}
                  <Show when={!s().prompt && !s().negative && s().step.prompt}>
                    {(text) => (
                      <CopyButton text={text()} label={`Copy ${s().name} Prompt`} class={COPY} />
                    )}
                  </Show>
                </div>
                <Show when={s().prompt}>
                  <Text
                    label={`Copy ${s().name} Prompt`}
                    before={s().before.prompt}
                    after={s().step.prompt ?? ""}
                    whole={s().anew}
                    of={props.of}
                  />
                </Show>
                <Show when={s().negative}>
                  <Text
                    label={`Copy ${s().name} Negative Prompt`}
                    name="Negative"
                    before={s().before.negative}
                    after={s().step.negative ?? ""}
                    whole={!i}
                    of={props.of}
                  />
                </Show>
              </li>
            )}
          </For>
        </ol>
      </DetailSection>
    </Show>
  );
}

/** An item's, for a place without its Details. */
export function ItemPromptHistory(props: { id: number; open?: boolean }) {
  const detail = useDetail(() => props.id);
  return <PromptHistory steps={ready(detail)?.history} of={props.id} open={props.open} />;
}

/** A finished job's, for a failed one and a chat's run. */
export function JobPromptHistory(props: { job: StoreJob; title?: string; open?: boolean }) {
  const history = useQuery(() => ({
    ...queries.jobHistory(props.job.id, props.job.updatedAt),
    enabled: finished(props.job),
  }));
  return (
    <PromptHistory
      steps={ready(history)?.steps ?? undefined}
      of={props.job.id}
      title={props.title}
      open={props.open}
    />
  );
}
