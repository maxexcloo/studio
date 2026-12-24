import { Check, Circle } from "lucide";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";

import type { RadianceChatCall } from "../../api/types.gen";
import { sendMessage } from "../../queries/chat";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Markdown } from "../../ui/markdown";

/** Chat's own tools, which show as part of the thread rather than as calls. */
export const thread = new Set(["ask", "plan"]);

/** One of Chat's own tool calls: a question or the turn's newest plan, `plan` naming its call. */
export const Own = (props: {
  call: RadianceChatCall;
  conversation: string;
  answerable: boolean;
  plan?: string;
}) => (
  <Switch>
    <Match when={props.call.function.name === "ask"}>
      <Ask
        arguments={props.call.function.arguments}
        conversation={props.conversation}
        answerable={props.answerable}
      />
    </Match>
    <Match when={props.call.function.name === "plan" && props.call.id === props.plan}>
      <Plan arguments={props.call.function.arguments} />
    </Match>
  </Switch>
);

/**
 * A question the assistant asked, with its choices to press under it while it waits for the
 * answer; pressing one sends it as the person's message, which the thread then shows.
 */
function Ask(props: { arguments?: string; conversation: string; answerable: boolean }) {
  const asked = createMemo(() => {
    try {
      const value = JSON.parse(props.arguments ?? "") as { question?: unknown; choices?: unknown };
      return {
        question: typeof value.question === "string" ? value.question : "",
        choices: Array.isArray(value.choices)
          ? value.choices.filter((c): c is string => typeof c === "string")
          : [],
      };
    } catch {
      return { question: "", choices: [] };
    }
  });
  const [sending, setSending] = createSignal(false);
  const answer = (choice: string) => {
    setSending(true);
    sendMessage(props.conversation, { content: choice }).catch(() => setSending(false));
  };
  return (
    <div class="space-y-2">
      <Show when={asked().question}>{(question) => <Markdown text={question()} />}</Show>
      <Show when={props.answerable && asked().choices.length}>
        <div class="flex flex-wrap gap-1.5">
          <For each={asked().choices} keyed={false}>
            {(choice) => (
              <Button
                size="sm"
                variant="secondary"
                class="rounded-full!"
                disabled={sending()}
                onClick={() => answer(choice())}
              >
                {choice()}
              </Button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** A reply's steps, each ticked once done. */
function Plan(props: { arguments?: string }) {
  const steps = createMemo(() => {
    try {
      const value = JSON.parse(props.arguments ?? "") as { steps?: unknown };
      return Array.isArray(value.steps)
        ? value.steps.filter(
            (s): s is { step: string; done?: boolean } =>
              !!s && typeof s === "object" && typeof (s as { step?: unknown }).step === "string",
          )
        : [];
    } catch {
      return [];
    }
  });
  return (
    <ol class="space-y-1 text-sm">
      <For each={steps()} keyed={false}>
        {(step) => (
          <li class={["flex items-start gap-2", step().done ? "text-muted" : ""]}>
            <Icon of={step().done ? Check : Circle} class="mt-0.5 size-4 shrink-0" />
            <span class="min-w-0 break-words">{step().step}</span>
          </li>
        )}
      </For>
    </ol>
  );
}
