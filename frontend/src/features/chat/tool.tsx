import { ChevronDown, CircleAlert, Ellipsis, Pencil, Repeat2, Shuffle } from "lucide";
import { createMemo, createSignal, Errored, For, Loading, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { RadianceChatCall, StoreJob, StoreMedia } from "../../api/types.gen";
import { count } from "../../lib/format";
import { useAppNavigate } from "../../lib/navigate";
import { useChatTools, useRunCall } from "../../queries/chat";
import { useJobs } from "../../queries/job-batch";
import { useLoraStrength, useLoraTitle } from "../../queries/library";
import { fetchItem, useMediaList } from "../../queries/media";
import { useModelName } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Spinner } from "../../ui/empty";
import { ErrorMessage } from "../../ui/error-message";
import { ShowMore } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Highlighted } from "../../ui/markdown-code";
import { Menu, type MenuItem } from "../../ui/menu";
import { composeDraft, recreate, updateDraft } from "../composer/draft";
import { ABOUT } from "../gallery/about";
import type { useItemActions } from "../gallery/actions";
import { isHeld, Own, thread } from "./ask";
import { type CallInputs, callInputs, callVerbs } from "./call";
import { CallEditor } from "./call-editor";
import { Fold } from "./call-fold";
import { Lines, Links } from "./links";
import { Found, Results } from "./results";
import { toolLine, toolOutcome, toolSummary, toolTitle } from "./tools";
import { fold, Unfolded } from "./unfolded";

type SharedActions = ReturnType<typeof useItemActions>;

/**
 * One tool call in a reply: a call that makes something as one card of what it made with and
 * makes, which can run again; a lookup as one quiet line that unfolds what it read; and any other
 * call as a card whose arguments, and the media a call such as Search Gallery found, fold away
 * under its name with how many it found. `chat` names the chat whose media stands in for a result
 * the call no longer has; `actions` shows the results' actions.
 */
export function Tool(props: {
  name: string;
  arguments?: string;
  result?: string;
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
  let line!: HTMLDetailsElement;
  const outcome = createMemo(() => toolOutcome(props.result));
  const [open, setOpen] = createSignal(false);
  const listed = () => (tools.isSuccess ? tools.data?.[props.name] : undefined);
  const title = () => listed()?.title ?? toolTitle(props.name);
  const state = () => {
    if (props.result === undefined) return "busy";
    if (outcome().error) return "failed";
    return "done";
  };
  const detail = () => outcome().error ?? "";
  // Media a call found rather than made; what it made shows below, unfolded.
  const found = () => (outcome().jobs.length ? [] : outcome().media);
  const foundLabel = () => {
    const n = found().length;
    return n ? `${n}${outcome().more ? "+" : ""} ${n === 1 ? "Item" : "Items"}` : "";
  };
  const asked = createMemo(() => (open() ? toolLine(props.arguments) : ""));
  const read = createMemo(() => (open() && lookup() ? toolSummary(props.result) : []));
  // A lookup (models, LoRAs, settings) neither makes nor finds media: one quiet line, as reasoning shows.
  const lookup = () => !props.chat && !outcome().error && !outcome().jobs.length && !found().length;
  return (
    <Show
      when={!outcome().jobs.length && !listed()?.rerun}
      fallback={
        <Errored fallback={null}>
          <Loading fallback={null}>
            <Generation
              name={props.name}
              title={title()}
              arguments={props.arguments}
              pending={props.result === undefined}
              outcome={outcome()}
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
          lookup()
            ? "min-w-0"
            : "max-w-full min-w-0 space-y-2 rounded-lg border border-border bg-surface p-3"
        }
      >
        <Fold
          ref={(el) => (line = el)}
          state={state()}
          title={title()}
          quiet={lookup()}
          onToggle={setOpen}
          extra={
            <>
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
              <Show when={foundLabel()}>
                <span class="shrink-0 font-normal text-muted tabular-nums">{foundLabel()}</span>
              </Show>
            </>
          }
        >
          <Show when={asked()}>
            <p class="text-xs break-words text-muted">{asked()}</p>
          </Show>
          <Show when={read().length}>
            <div class="space-y-0.5">
              <p class="text-xs font-medium text-muted">Found</p>
              <Unfolded
                text={read()
                  .map(([key, value]) => `${key}: ${value}`)
                  .join("\n")}
                onClose={() => fold(line)}
              >
                <Lines lines={read()} />
              </Unfolded>
            </div>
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
  const listed = (name: string) => (tools.isSuccess ? tools.data?.[name] : undefined);
  const runs = createMemo(() => {
    const runs: { calls: RadianceChatCall[]; folds: boolean; failed: boolean }[] = [];
    for (const call of props.calls) {
      const name = call.function.name;
      const outcome = toolOutcome(props.result(call.id));
      const folds = !listed(name)?.rerun && call.id !== props.lost && !outcome.jobs.length;
      const last = runs.at(-1);
      if (folds && last?.folds && last.calls[0]!.function.name === name) {
        last.calls.push(call);
        last.failed ||= !!outcome.error;
      } else runs.push({ calls: [call], folds, failed: !!outcome.error });
    }
    return runs;
  });
  const one = (call: () => RadianceChatCall) => (
    <Show
      when={
        isHeld(props.result(call().id)) ||
        (thread.has(call().function.name) && !toolOutcome(props.result(call().id)).error)
      }
      fallback={tool(call)}
    >
      <Own
        call={call()}
        conversation={props.conversation}
        answerable={props.answerable}
        plan={props.plan}
        held={isHeld(props.result(call().id))}
      />
    </Show>
  );
  const tool = (call: () => RadianceChatCall) => [
    <Tool
      name={call().function.name}
      arguments={call().function.arguments}
      result={props.result(call().id)}
      conversation={props.conversation}
      callId={call().id}
      busy={props.busy}
      chat={props.lost === call().id ? props.conversation : undefined}
      actions={props.actions}
      itemActions={props.itemActions}
      followUps={props.followUps}
    />,
    <Links name={call().function.name} result={props.result(call().id)} />,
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
            extra={<span class="shrink-0 tabular-nums">×{run().calls.length}</span>}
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
 * starts from, why it failed, and its results, which open the viewer. Its menu runs it again,
 * changes it first or opens it in the Composer; admins can unfold its arguments.
 */
function Generation(props: {
  name: string;
  title: string;
  arguments?: string;
  pending: boolean;
  outcome: ReturnType<typeof toolOutcome>;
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
  const made = () => known().flatMap((j) => (j.status === "done" ? (j.results ?? []) : []));
  // The call's results by the subject (set) each joins, in the order they first come.
  const groups = createMemo(() => {
    const by = new Map<number, number[]>();
    jobs.list().forEach((j, i) => by.set(j?.setId ?? 0, [...(by.get(j?.setId ?? 0) ?? []), i]));
    return [...by.values()];
  });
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
  const shape = () => {
    const s = known()[0]?.requestSummary;
    return s?.aspectRatio ?? s?.size?.replace("x", " × ") ?? inputs()?.aspect;
  };
  const detail = () =>
    [
      props.outcome.person && "Run by You",
      ...new Set(
        known().length
          ? known().map((j) => name(j.model))
          : [inputs()?.model && name(inputs()!.model)],
      ),
      shape(),
    ]
      .filter(Boolean)
      .join(" · ");
  const open = () =>
    navigate(
      `/${made().every((r) => r.kind === "video") ? "videos" : "images"}?ids=${made()
        .map((r) => r.id)
        .join(",")}`,
    );
  const strengthOf = useLoraStrength();
  const toComposer = async (i: CallInputs) => {
    if ((props.name === "reuse" || props.name === "more_like_this") && i.items[0]) {
      recreate(await fetchItem(i.items[0]!));
      if (i.prompts[0]) updateDraft({ prompt: i.prompts[0] });
    } else
      composeDraft(i.kind, {
        prompt: i.prompts[0] ?? "",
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
    navigate("/create");
  };
  const menu = (i: CallInputs): MenuItem[] => [
    {
      label: "Edit & Run…",
      description: "Changes it, then runs it again.",
      icon: <Icon of={Pencil} />,
      disabled: props.busy,
      onSelect: () => setEditing(true),
    },
    {
      label: "Run Again",
      description: ABOUT.runAgain,
      icon: <Icon of={Shuffle} />,
      disabled: props.busy || run.isPending,
      onSelect: () => run.mutate({ id: props.conversation, callId: props.callId }),
    },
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
          <Button variant="ghost" size="sm" class="-my-1 shrink-0" onClick={open}>
            Open
          </Button>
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
      <Show when={props.outcome.error}>{(error) => <ErrorMessage>{error()}</ErrorMessage>}</Show>
      <Show when={props.outcome.jobs.length}>
        <For each={groups()} keyed={false}>
          {(group, i) => {
            const list = () => group().map((at) => jobs.list()[at]);
            const shown = () => list().filter((j): j is StoreJob => !!j);
            return (
              <>
                <Show when={groups().length > 1}>
                  <h3 class="pt-1 text-xs font-medium text-muted">
                    {[shown()[0]?.setTitle, madeLabel(shown())].filter(Boolean).join(" · ")}
                  </h3>
                </Show>
                <Results
                  media={i ? [] : props.outcome.media}
                  jobs={group().map((at) => props.outcome.jobs[at]!)}
                  resolvedJobs={list}
                  reading={jobs.loading}
                  aspect={inputs()?.aspect}
                  actions={props.actions}
                  itemActions={props.itemActions}
                  followUps={props.followUps}
                  end={i === groups().length - 1 && raw() && detailsToggle()}
                />
              </>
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

const prompt = (p: string) => <p class="line-clamp-3 text-sm break-words text-muted">{p}</p>;

/** What a call makes with: its prompts (three, then Show More), LoRAs and the items it starts from. */
function Inputs(props: { inputs: CallInputs }) {
  const [all, setAll] = createSignal(false);
  const titleOf = useLoraTitle();
  const more = () => props.inputs.prompts.length - 3;
  return (
    <div class="space-y-1.5">
      <For each={props.inputs.prompts.slice(0, 3)}>{prompt}</For>
      <Show when={all()}>
        <div class="expand space-y-1.5">
          <For each={props.inputs.prompts.slice(3)}>{prompt}</For>
        </div>
      </Show>
      <Show when={more() > 0}>
        <ShowMore expanded={all()} onToggle={() => setAll(!all())} count={more()} />
      </Show>
      <Show when={props.inputs.loras.length || props.inputs.items.length}>
        <div class="flex flex-wrap items-center gap-1.5">
          <For each={props.inputs.items}>
            {(id) => (
              <img
                src={thumbUrl({ id })}
                alt=""
                loading="lazy"
                decoding="async"
                draggable="false"
                class="size-8 rounded-tile object-cover"
              />
            )}
          </For>
          <For each={props.inputs.loras}>
            {(l) => (
              <Chip size="sm">
                {l.strength === undefined ? titleOf(l.name) : `${titleOf(l.name)} ${l.strength}`}
              </Chip>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

const busy = new Set(["queued", "running", "cancelling"]);

/** What a generation's runs make: "4 Images", "1 Video". */
function madeLabel(jobs: StoreJob[]) {
  const videos = jobs.filter((j) => j.kind === "video").length;
  const images = jobs
    .filter((j) => j.kind !== "video")
    .reduce((n, j) => n + (j.requestSummary?.count ?? 1), 0);
  return [images && count(images, "Image"), videos && count(videos, "Video")]
    .filter(Boolean)
    .join(" · ");
}

/** What a chat made, oldest first, for a call whose own result an earlier Studio didn't keep. */
function ChatMedia(props: {
  chat: string;
  itemActions?: SharedActions;
  followUps?: () => StoreJob[];
}) {
  const list = useMediaList(() => ({
    "origin-ref": props.chat,
    verdict: "any",
    review: "any",
    sort: "oldest",
  }));
  const media = () =>
    list.data?.pages.flatMap((p) => p.items).filter((m): m is StoreMedia => !!m) ?? [];
  return (
    <Show when={media().length}>
      <Results
        media={media()}
        jobs={[]}
        itemActions={props.itemActions}
        followUps={props.followUps}
      />
    </Show>
  );
}
