import { createEffect, createMemo, createSignal, Errored, For, Loading, Show } from "solid-js";

import type { RadianceChatCall, StoreJob } from "../../../api/types.gen";
import { toolTitle } from "../../../app/tools/words";
import { same } from "../../../queries/jobs/job-batch";
import { useLoraTitle } from "../../../queries/library/library";
import { useModelNameOrId } from "../../../queries/models/models";
import { Spinner } from "../../../ui/marks/empty";
import { runContext, toolInfo } from "../answers/tool-info";
import { NON_GENERATION, toolLine, toolOutcome } from "../answers/tools";
import { Found } from "../results/results";
import { isHeld, Own, thread } from "./ask";
import { Fold } from "./call-fold";
import { Generation, type SharedActions } from "./generation";
import { Links } from "./links";
import { useChatTools } from "./queries";
import { ChatMedia, ToolDetails } from "./tool-view";
import { fold } from "./unfolded";
import { WrittenPrompt } from "./written-prompt";

/** The calls seen running here, so a chat opened later asks nothing about its old prompts. */
const watched = new Set<string>();

/**
 * One tool call in a reply: a call that makes something as one card of what it made with and
 * makes, which can run again; any other call as a card whose scope and count show on its heading
 * and whose structured results or found media unfold underneath. `chat` names the chat whose media
 * stands in for a result the call no longer has; `actions` shows the results' actions.
 */
export function Tool(props: {
  name: string;
  arguments?: string;
  result?: string;
  /** The text models that wrote its prompts. */
  writers?: string[];
  /** The conversation and the call's ID, for running it again; `busy` while a reply runs. */
  conversation: string;
  callId: string;
  busy: boolean;
  chat?: string;
  actions: boolean;
  itemActions?: SharedActions;
  followUps?: () => StoreJob[];
}) {
  const tools = useChatTools();
  const modelName = useModelNameOrId();
  const loraName = useLoraTitle();
  let line!: HTMLDetailsElement;
  const outcome = createMemo(() => toolOutcome(props.result));
  const [open, setOpen] = createSignal(false);
  const listed = () => (tools.isSuccess ? tools.data?.[props.name] : undefined);
  const title = () => listed()?.title ?? toolTitle(props.name);
  const isGeneration = () =>
    !NON_GENERATION.has(props.name) && (outcome().jobs.length > 0 || !!listed()?.rerun);
  const state = () => {
    if (props.result === undefined) return "busy";
    if (outcome().error) return "failed";
    return "done";
  };
  const call = () => `${props.conversation}:${props.callId}`;
  createEffect(
    () => (props.result === undefined ? call() : undefined),
    (running) => {
      if (running) watched.add(running);
    },
  );
  /** A prompt just written, or one unfolded to be read. */
  const wrote = () =>
    props.name === "rewrite_prompt" &&
    !outcome().error &&
    (open() || watched.has(call())) &&
    props.result;
  const detail = () => outcome().error ?? "";
  // Media a call found rather than made; what it made shows below, unfolded.
  const found = () => (isGeneration() ? [] : outcome().media);
  const foundLabel = () => {
    const n = found().length;
    return n ? `${n}${outcome().more ? "+" : ""} ${n === 1 ? "Item" : "Items"}` : "";
  };
  const info = createMemo(() =>
    found().length || isGeneration()
      ? {}
      : toolInfo(props.name, props.arguments, props.result, { model: modelName, lora: loraName }),
  );
  const asked = createMemo(() => (open() ? toolLine(props.arguments, modelName) : ""));
  const badge = () => foundLabel() || info().badge || "";
  const hasContent = () => !!(info().rows?.length || info().lines?.length || found().length);
  const quiet = () =>
    !props.chat && !outcome().error && !found().length && !badge() && !hasContent();
  return (
    <Show
      when={!isGeneration()}
      fallback={
        <Errored fallback={null}>
          <Loading fallback={null}>
            <Generation
              name={props.name}
              title={title()}
              arguments={props.arguments}
              pending={props.result === undefined}
              outcome={outcome()}
              writers={props.writers}
              rerun={!!listed()?.rerun}
              conversation={props.conversation}
              callId={props.callId}
              busy={props.busy}
              actions={props.actions}
              itemActions={props.itemActions}
              followUps={props.followUps}
            />
          </Loading>
        </Errored>
      }
    >
      <div
        class={
          quiet()
            ? "min-w-0"
            : "max-w-full min-w-0 space-y-2 rounded-lg border border-border bg-surface p-3"
        }
      >
        <Fold
          ref={(el) => (line = el)}
          state={state()}
          title={title()}
          quiet={quiet()}
          onToggle={setOpen}
          extra={
            <>
              <Show when={!detail() && info().context}>
                {(ctx) => (
                  <span class="min-w-0 truncate font-normal text-muted" title={ctx()}>
                    {ctx()}
                  </span>
                )}
              </Show>
              <Show when={detail()}>
                <span
                  class={[
                    "min-w-0 truncate font-normal",
                    outcome().error ? "text-danger" : "text-muted",
                  ]}
                  title={detail()}
                >
                  {detail()}
                </span>
              </Show>
              <Show when={badge()}>
                {(b) => <span class="shrink-0 font-normal text-muted tabular-nums">{b()}</span>}
              </Show>
            </>
          }
        >
          <Show when={asked() && asked() !== info().context}>
            <p class="text-xs break-words text-muted">{asked()}</p>
          </Show>
          <Show when={!found().length && (info().rows?.length || info().lines?.length)}>
            <ToolDetails info={info()} onClose={() => fold(line)} />
          </Show>
          {/* The thread gets only what was found's IDs, so it reads them in full once opened. */}
          <Show when={open() && found().length}>
            <Errored fallback={null}>
              <Loading fallback={<Spinner class="mx-auto" />}>
                <Found
                  ids={found().map((m) => m.id)}
                  itemActions={props.itemActions}
                  followUps={props.followUps}
                />
              </Loading>
            </Errored>
          </Show>
        </Fold>
        <Show when={wrote()}>
          {(result) => (
            <WrittenPrompt arguments={props.arguments} result={result()} writers={props.writers} />
          )}
        </Show>
        <Show when={props.chat}>
          {(chat) => (
            <Errored fallback={null}>
              <Loading fallback={null}>
                <ChatMedia
                  chat={chat()}
                  itemActions={props.itemActions}
                  followUps={props.followUps}
                />
              </Loading>
            </Errored>
          )}
        </Show>
      </div>
    </Show>
  );
}

/**
 * A reply's tool calls in order. Calls of one tool that follow one another fold into one quiet
 * line with how many there are, which opens to each; calls that make something keep their cards.
 */
export function Tools(props: {
  calls: RadianceChatCall[];
  result: (call: string) => string | undefined;
  writers: (call: string) => string[] | undefined;
  /** The call that shows the chat's media for runs whose results weren't kept. */
  lost?: string;
  plan?: string;
  conversation: string;
  busy: boolean;
  /** The newest reply, finished: a question in it still waits for its answer. */
  answerable: boolean;
  actions: boolean;
  itemActions?: SharedActions;
  followUps?: () => StoreJob[];
}) {
  const tools = useChatTools();
  const modelName = useModelNameOrId();
  const loraName = useLoraTitle();
  const about = (calls: RadianceChatCall[]) =>
    runContext(
      calls[0]!.function.name,
      calls.map((c) => ({ arguments: c.function.arguments, result: props.result(c.id) })),
      { model: modelName, lora: loraName },
    );
  const listed = (name: string) => (tools.isSuccess ? tools.data?.[name] : undefined);
  const runs = createMemo(
    () => {
      const runs: { calls: RadianceChatCall[]; folds: boolean; failed: boolean }[] = [];
      for (const call of props.calls) {
        const name = call.function.name;
        const outcome = toolOutcome(props.result(call.id));
        const folds =
          !listed(name)?.rerun &&
          call.id !== props.lost &&
          (NON_GENERATION.has(name) || !outcome.jobs.length);
        const last = runs.at(-1);
        if (folds && last?.folds && last.calls[0]!.function.name === name) {
          last.calls.push(call);
          last.failed ||= !!outcome.error;
        } else runs.push({ calls: [call], folds, failed: !!outcome.error });
      }
      return runs;
    },
    {
      equals: (a, b) =>
        a.length === b.length &&
        a.every(
          (r, i) =>
            r.folds === b[i]!.folds && r.failed === b[i]!.failed && same(r.calls, b[i]!.calls),
        ),
    },
  );
  // Each call reads its own result once, so one arriving wakes its card alone.
  const one = (call: () => RadianceChatCall) => {
    const result = createMemo(() => props.result(call().id));
    const held = createMemo(() => isHeld(result()));
    return (
      <Show
        when={held() || (thread.has(call().function.name) && !toolOutcome(result()).error)}
        fallback={tool(call, result)}
      >
        <Own
          call={call()}
          conversation={props.conversation}
          answerable={props.answerable}
          plan={props.plan}
          held={held()}
        />
      </Show>
    );
  };
  const tool = (call: () => RadianceChatCall, result: () => string | undefined) => [
    <Tool
      name={call().function.name}
      arguments={call().function.arguments}
      result={result()}
      writers={props.writers(call().id)}
      conversation={props.conversation}
      callId={call().id}
      busy={props.busy}
      chat={props.lost === call().id ? props.conversation : undefined}
      actions={props.actions}
      itemActions={props.itemActions}
      followUps={props.followUps}
    />,
    <Links name={call().function.name} result={result()} />,
  ];
  return (
    <For each={runs()} keyed={(run) => run.calls[0]!.id}>
      {(run) => (
        <Show when={run().calls.length > 1} fallback={one(() => run().calls[0]!)}>
          <Fold
            state={
              run().calls.some((call) => props.result(call.id) === undefined)
                ? "busy"
                : run().failed
                  ? "failed"
                  : "done"
            }
            title={
              listed(run().calls[0]!.function.name)?.title ??
              toolTitle(run().calls[0]!.function.name)
            }
            quiet
            extra={
              <>
                <span class="shrink-0 tabular-nums">×{run().calls.length}</span>
                <span class="min-w-0 truncate">{about(run().calls)}</span>
              </>
            }
          >
            <div class="space-y-2 pl-6">
              <For each={run().calls} keyed={(call) => call.id}>
                {one}
              </For>
            </div>
          </Fold>
        </Show>
      )}
    </For>
  );
}
