import { Check, Circle } from "lucide";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { AssistantArea, RadianceChatCall } from "../../../api/types.gen";
import { toolTitle } from "../../../app/tools/words";
import { useModelNameOrId } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { Markdown } from "../../../ui/text/markdown";
import { toolLine } from "../answers/tools";
import { pickDraft } from "../conversation/asked";
import { sendMessage } from "../conversation/send";
import { callArea } from "./call";
import { useAllowCall, useChatTools } from "./queries";

/** Chat's own tools, which show as part of the thread rather than as calls. */
export const thread = new Set(["ask", "plan"]);

/** Whether a call's result says it waits for the person to allow it. */
export const isHeld = (result: string | undefined) => !!result?.startsWith('{"held":');

/** One of Chat's own tool calls: a question or the turn's newest plan, `plan` naming its call. */
export const Own = (props: {
  call: RadianceChatCall;
  conversation: string;
  answerable: boolean;
  plan?: string;
  held?: boolean;
}) => (
  <Switch>
    <Match when={props.held}>
      <Held call={props.call} conversation={props.conversation} answerable={props.answerable} />
    </Match>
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
 * answer; pressing one places it into the chat input box without submitting so it can be edited.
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
                class="h-auto! max-w-full rounded-2xl! py-1.5 text-left whitespace-normal! wrap-break-word"
                onClick={() => pickDraft({ chat: props.conversation, text: choice() })}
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

/** The part of a picture an edit would change, marked on it, as a model finds the wrong place at times. */
function Place(props: { id: number; area: AssistantArea }) {
  return (
    <div class="relative w-fit overflow-hidden rounded-md">
      <img src={thumbUrl(props)} alt="Picture to edit" class="block max-h-64 max-w-full" />
      <span
        role="img"
        aria-label="Place to Change"
        class="absolute border-2 border-on-media ring-1 ring-shade/60"
        style={{
          left: `${props.area.left}%`,
          top: `${props.area.top}%`,
          width: `${props.area.right - props.area.left}%`,
          height: `${props.area.bottom - props.area.top}%`,
        }}
      />
    </div>
  );
}

/**
 * A call waiting for the person, an outside one that changes something or a risky one of Studio's
 * own: what it would run, then Allow, Always Allow for an outside tool, or Don't Allow, which joins the thread as their answer.
 */
function Held(props: { call: RadianceChatCall; conversation: string; answerable: boolean }) {
  const allow = useAllowCall();
  const tools = useChatTools();
  const modelName = useModelNameOrId();
  const [sending, setSending] = createSignal(false);
  const title = () =>
    (tools.isSuccess ? tools.data?.[props.call.function.name]?.title : undefined) ??
    toolTitle(props.call.function.name);
  const place = createMemo(() => callArea(props.call.function.name, props.call.function.arguments));
  const outside = () => props.call.function.name.includes("__");
  const busy = () => sending() || allow.isPending;
  const run = (always: boolean) =>
    void allow.mutate({ id: props.conversation, callId: props.call.id, always }).catch(() => {});
  return (
    <div class="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <p class="font-medium">{title()}</p>
      <Show when={place()}>{(at) => <Place id={at().id} area={at().area} />}</Show>
      <Show when={place()?.change || toolLine(props.call.function.arguments, modelName)}>
        {(line) => <p class="text-xs break-words text-muted">{line()}</p>}
      </Show>
      <Show when={props.answerable}>
        <div class="flex flex-wrap gap-1.5">
          <Button size="sm" disabled={busy()} onClick={() => run(false)}>
            Allow
          </Button>
          <Show when={outside()}>
            <Button size="sm" variant="secondary" disabled={busy()} onClick={() => run(true)}>
              Always Allow
            </Button>
          </Show>
          <Button
            size="sm"
            variant="tertiary"
            disabled={busy()}
            onClick={() => {
              setSending(true);
              sendMessage(props.conversation, { content: "Don't Allow" }).catch(() =>
                setSending(false),
              );
            }}
          >
            Don't Allow
          </Button>
        </div>
      </Show>
    </div>
  );
}
