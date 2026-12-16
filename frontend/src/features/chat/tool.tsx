import { ChevronDown, CircleAlert, Sparkles } from "lucide";
import { createSignal, Errored, For, Loading, Show } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { count } from "../../lib/format";
import { useChatTools } from "../../queries/chat";
import { useMediaList } from "../../queries/media";
import { modelName, useModels } from "../../queries/models";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Results, useJobs } from "./results";
import { toolArguments, toolOutcome, toolTitle } from "./tools";

/**
 * One tool call in a reply as one card: its name, the model and settings of the runs it queued
 * once, then all their results; a lookup is one quiet line. Its arguments, and the media a call such as Search Gallery found,
 * fold away under its name, which shows how many it found.
 */
/** `chat` names the chat whose media this call shows in place of a result it no longer has. */
export function Tool(props: { name: string; arguments?: string; result?: string; chat?: string }) {
  const tools = useChatTools();
  const models = useModels();
  const outcome = () => toolOutcome(props.result);
  const jobs = useJobs(() => outcome().jobs);
  const known = () => jobs().filter((j): j is StoreJob => !!j);
  const [open, setOpen] = createSignal(false);
  const title = () =>
    (tools.isSuccess ? tools.data?.[props.name]?.title : undefined) ?? toolTitle(props.name);
  const state = () => {
    if (props.result === undefined) return "busy";
    if (outcome().error) return "failed";
    const all = known();
    if (all.length < outcome().jobs.length || all.some((j) => busy.has(j.status))) return "busy";
    return all.length && all.every((j) => j.status === "failed") ? "failed" : "done";
  };
  const detail = () =>
    outcome().error ??
    [
      ...new Set(
        known().map((j) => modelName(models.isSuccess ? models.data : undefined, j.model)),
      ),
    ].join(", ");
  // Media a call found rather than made; what it made shows below, unfolded.
  const found = () => (outcome().jobs.length ? [] : outcome().media);
  const foundLabel = () => {
    const n = found().length;
    return n ? `${n}${outcome().more ? "+" : ""} ${n === 1 ? "Item" : "Items"}` : "";
  };
  const args = () => toolArguments(props.arguments);
  const failed = () => state() === "failed";
  // A lookup (models, LoRAs, settings) neither makes nor finds media: one quiet line, as reasoning shows.
  const lookup = () => !props.chat && !outcome().error && !outcome().jobs.length && !found().length;
  return (
    <Show
      when={!lookup()}
      fallback={
        <p class="flex min-h-6 min-w-0 items-center gap-2 text-sm text-muted">
          <Show when={state() !== "busy"} fallback={<Spinner />}>
            <Icon of={Sparkles} class="size-4 shrink-0" />
          </Show>
          <span class="shrink-0">{title()}</span>
          <span class="min-w-0 truncate">
            {args()
              .map(([, v]) => v)
              .join(" · ")}
          </span>
        </p>
      }
    >
      <div class="max-w-full min-w-0 space-y-2 rounded-lg border border-border bg-surface p-3">
        <details class="group min-w-0" onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary class="flex min-h-6 min-w-0 cursor-pointer list-none items-center gap-2 text-sm font-medium">
            <Show when={state() !== "busy"} fallback={<Spinner />}>
              <Icon
                of={failed() ? CircleAlert : Sparkles}
                class={["size-4 shrink-0", failed() ? "text-danger" : "text-muted"]}
              />
            </Show>
            <span class="shrink-0">{title()}</span>
            <Show when={detail()}>
              <span
                class={[
                  "min-w-0 truncate font-normal",
                  outcome().error ? "text-danger" : "text-muted",
                ]}
              >
                {detail()}
              </span>
            </Show>
            <Show when={foundLabel()}>
              <span class="shrink-0 font-normal text-muted tabular-nums">{foundLabel()}</span>
            </Show>
            <span class="flex-1" />
            <Icon
              of={ChevronDown}
              class="size-4 shrink-0 text-muted transition-transform group-open:rotate-180"
            />
          </summary>
          <Show when={open()}>
            <div class="space-y-2 pt-2 pl-6">
              <Show when={args().length} fallback={<p class="text-xs text-muted">No arguments.</p>}>
                <dl class="space-y-0.5 text-xs">
                  <For each={args()}>
                    {([key, value]) => (
                      <div class="flex gap-3">
                        <dt class="w-24 shrink-0 text-muted">{key}</dt>
                        <dd class="min-w-0 break-words whitespace-pre-wrap">{value}</dd>
                      </div>
                    )}
                  </For>
                </dl>
              </Show>
              <Show when={found().length}>
                <Errored fallback={null}>
                  <Loading fallback={null}>
                    <Results media={found()} jobs={[]} small />
                  </Loading>
                </Errored>
              </Show>
            </div>
          </Show>
        </details>
        <Show when={runInfo(known())}>
          {(info) => <p class="pl-6 text-xs text-muted">{info()}</p>}
        </Show>
        <Show when={props.chat}>
          {(chat) => (
            <Errored fallback={null}>
              <Loading fallback={null}>
                <ChatMedia chat={chat()} />
              </Loading>
            </Errored>
          )}
        </Show>
        <Show when={outcome().jobs.length}>
          <Errored fallback={null}>
            <Loading fallback={null}>
              <Results media={outcome().media} jobs={outcome().jobs} />
            </Loading>
          </Errored>
        </Show>
      </div>
    </Show>
  );
}

const busy = new Set(["queued", "running", "cancelling"]);

/** The call's settings, once: the first run's size, length and steps, and what all its runs make. */
function runInfo(jobs: StoreJob[]) {
  const s = jobs[0]?.requestSummary;
  if (!s) return "";
  const videos = jobs.filter((j) => j.kind === "video").length;
  const images = jobs
    .filter((j) => j.kind !== "video")
    .reduce((n, j) => n + (j.requestSummary?.count ?? 1), 0);
  return [
    s.size?.replace("x", "×") ?? s.aspectRatio,
    s.seconds && `${s.seconds} s`,
    s.steps && `${s.steps} Steps`,
    images && count(images, "Image"),
    videos && count(videos, "Video"),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What a chat made, oldest first, for a call whose own result an earlier Studio didn't keep. */
function ChatMedia(props: { chat: string }) {
  const list = useMediaList(() => ({ "origin-ref": props.chat, sort: "oldest" }));
  const media = () =>
    list.data?.pages.flatMap((p) => p.items).filter((m): m is StoreMedia => !!m) ?? [];
  return (
    <Show when={media().length}>
      <Results media={media()} jobs={[]} />
    </Show>
  );
}
