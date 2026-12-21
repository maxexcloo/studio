import { useNavigate } from "@solidjs/router";
import { ChevronDown, CircleAlert, Sparkles } from "lucide";
import { createMemo, createSignal, Errored, For, Loading, Show } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { count } from "../../lib/format";
import { useChatTools } from "../../queries/chat";
import { useMediaList } from "../../queries/media";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import type { useItemActions } from "../gallery/actions";
import { Results, useJobs } from "./results";
import { toolArguments, toolOutcome, toolTitle } from "./tools";

type SharedActions = ReturnType<typeof useItemActions>;

/**
 * One tool call in a reply: a generation as one card of what it makes, a lookup as one quiet line
 * naming it, and any other call as a card whose arguments, and the media a call such as Search
 * Gallery found, fold away under its name with how many it found. `chat` names the chat whose
 * media stands in for a result the call no longer has; `actions` shows the results' actions.
 */
export function Tool(props: {
  name: string;
  arguments?: string;
  result?: string;
  chat?: string;
  actions: boolean;
  itemActions?: SharedActions;
  followUps?: () => StoreJob[];
}) {
  const tools = useChatTools();
  const outcome = createMemo(() => toolOutcome(props.result));
  const [open, setOpen] = createSignal(false);
  const title = () =>
    (tools.isSuccess ? tools.data?.[props.name]?.title : undefined) ?? toolTitle(props.name);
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
  const args = createMemo(() => (open() ? toolArguments(props.arguments) : []));
  const failed = () => state() === "failed";
  // A lookup (models, LoRAs, settings) neither makes nor finds media: one quiet line, as reasoning shows.
  const lookup = () => !props.chat && !outcome().error && !outcome().jobs.length && !found().length;
  return (
    <Show
      when={!outcome().jobs.length}
      fallback={
        <Errored fallback={null}>
          <Loading fallback={null}>
            <Generation
              media={outcome().media}
              jobs={outcome().jobs}
              actions={props.actions}
              itemActions={props.itemActions}
              followUps={props.followUps}
            />
          </Loading>
        </Errored>
      }
    >
      <Show
        when={!lookup()}
        fallback={
          <p class="flex min-h-6 min-w-0 items-center gap-2 text-sm text-muted">
            <Show when={state() !== "busy"} fallback={<Spinner />}>
              <Icon of={Sparkles} class="size-4 shrink-0" />
            </Show>
            <span class="min-w-0 truncate">{title()}</span>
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
                  title={detail()}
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
                <Show when={args().length}>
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
                      <Results
                        media={found()}
                        jobs={[]}
                        itemActions={props.itemActions}
                        followUps={props.followUps}
                        small
                      />
                    </Loading>
                  </Errored>
                </Show>
              </div>
            </Show>
          </details>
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
    </Show>
  );
}

/**
 * A generation as one card: what it makes, its model and shape, and Open for the gallery narrowed
 * to what it made, then its results, which open the viewer.
 */
function Generation(props: {
  media: StoreMedia[];
  jobs: number[];
  actions: boolean;
  itemActions?: SharedActions;
  followUps?: () => StoreJob[];
}) {
  const models = useModels();
  const navigate = useNavigate();
  const jobs = useJobs(() => props.jobs);
  const known = createMemo(() => jobs.list().filter((j): j is StoreJob => !!j));
  const running = () => jobs.loading() || known().some((j) => busy.has(j.status));
  const failed = () =>
    !running() && known().length > 0 && known().every((j) => j.status === "failed");
  const made = () => known().flatMap((j) => (j.status === "done" ? (j.results ?? []) : []));
  const shape = () => {
    const s = known()[0]?.requestSummary;
    return s?.aspectRatio ?? s?.size?.replace("x", "×");
  };
  const detail = () =>
    [
      ...new Set(
        known().map((j) => modelName(models.isSuccess ? models.data : undefined, j.model)),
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
  return (
    <div class="max-w-full min-w-0 space-y-2 rounded-lg border border-border bg-surface p-3">
      <div class="flex min-h-8 min-w-0 items-center gap-2 text-sm">
        <Show when={running()}>
          <Spinner />
        </Show>
        <Show when={failed()}>
          <Icon of={CircleAlert} class="size-4 shrink-0 text-danger" />
        </Show>
        <span class="shrink-0 font-medium">{madeLabel(known())}</span>
        <span class="min-w-0 flex-1 truncate text-muted">{detail()}</span>
        <Show when={made().length}>
          <Button variant="ghost" size="sm" class="-my-1 -mr-1 shrink-0" onClick={open}>
            Open
          </Button>
        </Show>
      </div>
      <Results
        media={props.media}
        jobs={props.jobs}
        resolvedJobs={jobs.list}
        actions={props.actions}
        itemActions={props.itemActions}
        followUps={props.followUps}
      />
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
