import { ChevronDown, CircleAlert, Ellipsis, Pencil, Repeat2, Shuffle } from "lucide";
import { createMemo, createSignal, Errored, flush, For, Loading, Show } from "solid-js";

import type { RadianceChatCall, StoreJob } from "../../api/types.gen";
import { queries } from "../../data/cache/queries";
import { useAppNavigate } from "../../lib/history/navigate";
import { desktop } from "../../lib/screen/viewport";
import { count } from "../../lib/values/format";
import { isAdmin, useMe } from "../../queries/account/settings";
import { queryClient } from "../../queries/client/client";
import { same, useJobs } from "../../queries/jobs/job-batch";
import { useLoraStrength, useLoraTitle } from "../../queries/library/library";
import { fetchItem } from "../../queries/media/media";
import { useModelName, useModelNameOrId } from "../../queries/models/models";
import { Button } from "../../ui/buttons/button";
import { Spinner } from "../../ui/marks/empty";
import { ErrorMessage } from "../../ui/marks/error-message";
import { Icon } from "../../ui/marks/icon";
import { Menu, type MenuItem } from "../../ui/menus/menu";
import { Highlighted } from "../../ui/text/markdown-code";
import { pickCharacter } from "../composer/characters/reference-characters";
import { composeDraft, composeVoices, recreate, updateDraft } from "../composer/draft/draft";
import { ABOUT } from "../items/menus/about";
import type { useItemActions } from "../items/menus/actions";
import { askedSize } from "../models/profile";
import { runContext, toolInfo } from "./answers/tool-info";
import { NON_GENERATION, toolLine, toolOutcome, toolTitle } from "./answers/tools";
import { isHeld, Own, thread } from "./ask";
import { callCharacters, type CallInputs, callInputs, callVerbs } from "./call";
import { CallEditor } from "./call-editor";
import { Fold } from "./call-fold";
import { Inputs } from "./call-inputs";
import { useChatTools, useRunCall } from "./call-queries";
import { Act } from "./card-actions";
import { Links } from "./links";
import { Found, Results } from "./results";
import { jobGroups } from "./runs";
import { ChatMedia, ToolDetails } from "./tool-view";
import { fold, Unfolded } from "./unfolded";
import { Writers, writtenBy } from "./writers";

/**
 * Puts a generate call's characters in the draft opened from it, as the call's own words and
 * pictures leave out what Studio added for them: those its result shows, else those it names.
 */
async function takeCharacters(json: string | undefined, result?: number) {
  const item = result && (await fetchItem(result));
  const named = callCharacters(json);
  const saved = (await queryClient.fetchQuery(queries.characters())) ?? [];
  flush();
  for (const c of saved)
    if (item ? item.characters?.includes(c.id) : named.includes(c.name.toLowerCase()))
      pickCharacter(c, true);
}

type SharedActions = ReturnType<typeof useItemActions>;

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
  const asked = createMemo(() => (open() ? toolLine(props.arguments) : ""));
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

/**
 * A call that makes something as one card: what it is making or made, with its model and shape,
 * and Open for the gallery narrowed to what it made; then its prompts, LoRAs and the items it
 * starts from, why it failed, and its results, which open the viewer, by model where several make them. Its menu runs it again,
 * changes it first or opens it in the Composer; admins can unfold its arguments.
 */
function Generation(props: {
  name: string;
  title: string;
  arguments?: string;
  pending: boolean;
  outcome: ReturnType<typeof toolOutcome>;
  writers?: string[];
  rerun: boolean;
  conversation: string;
  callId: string;
  busy: boolean;
  actions: boolean;
  itemActions?: SharedActions;
  followUps?: () => StoreJob[];
}) {
  const me = useMe();
  const navigate = useAppNavigate();
  const run = useRunCall();
  const [editing, setEditing] = createSignal(false);
  const [details, setDetails] = createSignal(false);
  const raw = () => (isAdmin(me) ? props.arguments : undefined);
  const detailsToggle = (alone?: boolean) => (
    <Button
      variant="ghost"
      size="sm"
      class={alone ? "-ml-3" : undefined}
      tone="muted"
      aria-expanded={details()}
      onClick={() => setDetails((d) => !d)}
    >
      Details
      <Icon of={ChevronDown} class={["transition-transform", { "rotate-180": details() }]} />
    </Button>
  );
  const inputs = createMemo(() => callInputs(props.name, props.arguments));
  const jobs = useJobs(() => props.outcome.jobs);
  const known = createMemo(() => jobs.list().filter((j): j is StoreJob => !!j));
  const running = () => props.pending || jobs.loading() || known().some((j) => busy.has(j.status));
  const failed = () =>
    !!props.outcome.error ||
    (!running() && known().length > 0 && known().every((j) => j.status === "failed"));
  const made = createMemo(
    () => known().flatMap((j) => (j.status === "done" ? (j.results ?? []) : [])),
    { equals: (a, b) => a.length === b.length && a.every((x, i) => x.id === b[i]!.id) },
  );
  const groups = createMemo(() => jobGroups(jobs.list()), {
    equals: (a, b) => a.length === b.length && a.every((g, i) => same(g, b[i]!)),
  });
  const models = createMemo(() => [...new Set(known().map((j) => j.model))], { equals: same });
  const sets = () => new Set(known().map((j) => j.setId)).size;
  /** What sets a group apart from the card's others: its subject, its model, and what it makes. */
  const heading = (group: StoreJob[]) =>
    groups().length > 1 && group[0]
      ? [
          sets() > 1 && group[0].setTitle,
          models().length > 1 && name(group[0].model),
          madeLabel(group),
        ]
          .filter(Boolean)
          .join(" · ")
      : undefined;
  const name = useModelName();
  const label = () => {
    const [doing, done] = callVerbs(
      props.name,
      known().length > 0 && known().every((j) => j.action === "extend"),
    );
    const what = madeLabel(known());
    if (!known().length) return running() ? doing : props.title;
    if (running()) return `${doing} ${what}`;
    return failed() ? `${what} Failed` : `${done} ${what}`;
  };
  const shape = ({ kind, requestSummary: s }: StoreJob) =>
    s?.aspectRatio ?? (s?.size && askedSize(kind, s.size));
  const detail = () =>
    [
      props.outcome.person && "Run by You",
      // Several models each head their own results instead.
      known().length
        ? models().length === 1 && name(models()[0]!)
        : inputs()?.model && name(inputs()!.model),
      known().map(shape)[0] ?? inputs()?.aspect,
    ]
      .filter(Boolean)
      .join(" · ");
  const open = () =>
    navigate(
      `/${made().every((r) => r.kind === "video") ? "videos" : made().every((r) => r.kind === "audio") ? "audio" : "images"}?ids=${made()
        .map((r) => r.id)
        .join(",")}`,
    );
  const strengthOf = useLoraStrength();
  const toComposer = async (i: CallInputs) => {
    const history = writtenBy(i.prompts[0], props.writers);
    if ((props.name === "reuse" || props.name === "more_like_this") && i.items[0]) {
      recreate(await fetchItem(i.items[0]!));
      if (i.prompts[0]) updateDraft({ prompt: i.prompts[0], history });
    } else if (i.kind === "audio")
      await composeVoices(i.items, i.transcripts, {
        prompt: i.prompts[0] ?? "",
        history,
        ...(i.model && { model: i.model }),
        ...(i.count && { count: i.count }),
        ...(i.seconds && { seconds: i.seconds }),
        ...(i.instructions && { instructions: i.instructions }),
        ...(i.voice && { voice: i.voice }),
      });
    else
      composeDraft(i.kind, {
        prompt: i.prompts[0] ?? "",
        history,
        ...(i.model && { model: i.model }),
        ...(i.aspect && { aspect: i.aspect }),
        ...(i.count && { count: i.count }),
        loras: i.loras.map((l) => ({
          name: l.name,
          strength: l.strength ?? strengthOf(l.name),
          enabled: true,
        })),
        references: props.name === "animate" ? i.items.slice(0, 1) : i.items,
      });
    if (props.name === "generate" && i.kind !== "audio")
      await takeCharacters(props.arguments, made()[0]?.id);
    navigate("/create");
  };
  const menu = (i: CallInputs): MenuItem[] => [
    {
      label: "Edit & Run…",
      icon: <Icon of={Pencil} />,
      disabled: props.busy,
      onSelect: () => setEditing(true),
    },
    ...(!desktop()
      ? [
          {
            label: "Run Again",
            icon: <Icon of={Shuffle} />,
            disabled: props.busy || run.isPending,
            onSelect: () => run.mutate({ id: props.conversation, callId: props.callId }),
          },
        ]
      : []),
    {
      label: "Recreate in Composer",
      description: ABOUT.toComposer,
      divider: true,
      icon: <Icon of={Repeat2} />,
      disabled: !i.items.length && !i.prompts.length,
      onSelect: () => void toComposer(i),
    },
  ];
  return (
    // As wide as its results, and the full width while its editor is open.
    <div
      class={[
        "max-w-full min-w-0 space-y-2 rounded-lg border border-border bg-surface p-3",
        editing() ? "w-full" : "w-fit",
      ]}
    >
      <div class="flex min-h-8 min-w-0 items-center gap-2 text-sm">
        <Show when={running()}>
          <Spinner />
        </Show>
        <Show when={failed()}>
          <Icon of={CircleAlert} class="size-4 shrink-0 text-danger" />
        </Show>
        <span class="shrink-0 font-medium">{label()}</span>
        <span class="min-w-0 flex-1 truncate text-muted">{detail()}</span>
        <Show when={made().length}>
          <Button
            variant="ghost"
            size="sm"
            tone="muted"
            title="Shows these results in the gallery."
            class="-my-1 shrink-0"
            onClick={open}
          >
            Open
          </Button>
        </Show>
        <Show when={desktop() && props.rerun && inputs()}>
          <Act
            label="Run Again"
            icon={<Icon of={Shuffle} />}
            disabled={props.busy || run.isPending}
            onClick={() => run.mutate({ id: props.conversation, callId: props.callId })}
          />
        </Show>
        <Show when={props.rerun && inputs()}>
          {(i) => (
            <Menu
              label="More"
              placement="bottom-end"
              items={() => menu(i())}
              trigger={(t) => (
                <Button
                  {...t}
                  variant="ghost"
                  size="sm"
                  label="More"
                  class="-my-1 -mr-1 shrink-0"
                  tone="muted"
                >
                  <Icon of={Ellipsis} />
                </Button>
              )}
            />
          )}
        </Show>
      </div>
      <Show when={inputs()}>{(i) => <Inputs inputs={i()} />}</Show>
      <Writers models={props.writers ?? []} jobs={known()} />
      <Show when={props.outcome.error}>{(error) => <ErrorMessage>{error()}</ErrorMessage>}</Show>
      <Show when={props.outcome.jobs.length}>
        <For each={groups()} keyed={false}>
          {(group, i) => {
            const list = () => group().map((at) => jobs.list()[at]);
            const shown = () => list().filter((j): j is StoreJob => !!j);
            return (
              <Results
                heading={heading(shown())}
                media={i ? [] : props.outcome.media}
                jobs={group().map((at) => props.outcome.jobs[at]!)}
                resolvedJobs={list}
                reading={jobs.loading}
                aspect={inputs()?.aspect}
                actions={props.actions}
                itemActions={props.itemActions}
                followUps={props.followUps}
                lead={i === groups().length - 1 && raw() && detailsToggle()}
              />
            );
          }}
        </For>
      </Show>
      <Show when={raw() && !props.outcome.jobs.length}>{detailsToggle(true)}</Show>
      <Show when={raw() && details()}>
        <Unfolded
          text={pretty(raw()!)}
          onClose={() => setDetails(false)}
          class="expand font-mono text-xs"
        >
          <Highlighted text={pretty(raw()!)} lang="json" />
        </Unfolded>
      </Show>
      <Show when={editing() && inputs()}>
        {(i) => (
          <CallEditor
            chat={props.conversation}
            call={{ id: props.callId, name: props.name, arguments: props.arguments }}
            inputs={i()}
            onClose={() => setEditing(false)}
          />
        )}
      </Show>
    </div>
  );
}

/** A call's arguments laid out for reading. */
const pretty = (json: string) => {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
};

const busy = new Set(["queued", "running", "cancelling"]);

/** What a generation's runs make: "4 Images", "1 Video", "1 Audio". */
function madeLabel(jobs: StoreJob[]) {
  const videos = jobs.filter((j) => j.kind === "video").length;
  const audio = jobs.filter((j) => j.kind === "audio").length;
  const images = jobs
    .filter((j) => j.kind !== "video" && j.kind !== "audio")
    .reduce((n, j) => n + (j.requestSummary?.count ?? 1), 0);
  return [
    images && count(images, "Image"),
    videos && count(videos, "Video"),
    audio && count(audio, "Audio", "Audio"),
  ]
    .filter(Boolean)
    .join(" · ");
}
