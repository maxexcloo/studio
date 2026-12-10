import { useNavigate } from "@solidjs/router";
import { CircleAlert, Images, RotateCcw, Sparkles } from "lucide";
import { Errored, For, Loading, Show } from "solid-js";
import type { StoreMedia } from "studio-web/types";

import { api } from "../../api/client";
import { thumbUrl } from "../../api/media";
import { useChatJob, useChatTools } from "../../queries/chat";
import { useItem } from "../../queries/media";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { recreate } from "../composer/draft";
import { viewerPath } from "../viewer/link";
import { toolOutcome, toolTitle } from "./tools";

function Thumb(props: { id: number; kind?: string }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      aria-label={props.kind === "video" ? "Open Video" : "Open Image"}
      onClick={() => navigate(viewerPath({ id: props.id, kind: props.kind ?? "image" }))}
      class="overflow-hidden rounded-md outline-none focus-visible:status-focused"
    >
      <img
        src={thumbUrl({ id: props.id })}
        alt=""
        loading="lazy"
        class="aspect-square size-28 bg-default object-cover"
      />
    </button>
  );
}

/** A queued job: its progress, then its results with Recreate in Composer and Show in Gallery. */
function Job(props: { id: number }) {
  const navigate = useNavigate();
  const job = useChatJob(() => props.id);
  const ids = () => (job.data.resultIds ?? []) as number[];
  const again = async () => {
    recreate(await api.request("GET /api/media/{id}", { params: { id: String(ids()[0]) } }));
    navigate("/create");
  };
  return (
    <Show
      when={job.data.status === "done"}
      fallback={
        <Show
          when={job.data.status === "failed"}
          fallback={
            <p role="status" class="flex items-center gap-2 text-xs text-muted">
              <Spinner />
              {job.data.status === "running"
                ? `${Math.round(job.data.progress)}%`
                : job.data.status === "queued"
                  ? "Queued"
                  : "Stopped"}
            </p>
          }
        >
          <p class="text-xs text-danger">{job.data.error || "Failed"}</p>
        </Show>
      }
    >
      <div class="space-y-2">
        <div class="flex flex-wrap gap-1">
          <For each={ids()}>
            {(id) => (
              <Loading fallback={<Spinner />}>
                <Result id={id} />
              </Loading>
            )}
          </For>
        </div>
        <Show when={ids().length}>
          <div class="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => void again()}>
              <Icon of={RotateCcw} />
              Recreate in Composer
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate(`/images?ids=${ids().join(",")}`)}
            >
              <Icon of={Images} />
              Show in Gallery
            </Button>
          </div>
        </Show>
      </div>
    </Show>
  );
}

function Result(props: { id: number }) {
  const item = useItem(() => props.id);
  return <Thumb id={props.id} kind={item.data.kind} />;
}

/** One tool call in a reply: its name, then its outcome once its reply arrives. */
export function Tool(props: { name: string; result?: string }) {
  const tools = useChatTools();
  const outcome = () => toolOutcome(props.result);
  const title = () =>
    (tools.isSuccess ? tools.data?.[props.name]?.title : undefined) ?? toolTitle(props.name);
  return (
    <div class="max-w-md space-y-2 rounded-lg border border-border bg-surface p-3">
      <p class="flex items-center gap-2 text-sm font-medium">
        <Show when={props.result !== undefined} fallback={<Spinner />}>
          <Icon
            of={outcome().error ? CircleAlert : Sparkles}
            class={["size-4", outcome().error ? "text-danger" : "text-muted"]}
          />
        </Show>
        {title()}
        <Show when={outcome().error}>
          <span class="min-w-0 truncate font-normal text-danger">{outcome().error}</span>
        </Show>
      </p>
      <Show when={outcome().media.length || outcome().jobs.length}>
        <div class="flex flex-wrap gap-1">
          <For each={outcome().media as StoreMedia[]}>
            {(m) => <Thumb id={m.id} kind={m.kind} />}
          </For>
        </div>
        <For each={outcome().jobs}>
          {(id) => (
            <Errored fallback={null}>
              <Loading fallback={<Spinner />}>
                <Job id={id} />
              </Loading>
            </Errored>
          )}
        </For>
      </Show>
    </div>
  );
}
