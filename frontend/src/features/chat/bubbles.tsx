import { useMutation } from "@tanstack/solid-query";
import { ChevronDown, Pencil, RefreshCw } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { api } from "../../api/client";
import { thumbUrl } from "../../api/media";
import type { ChatMessage, ChatVersions } from "../../api/types.gen";
import {
  thoughts,
  type Routing,
  useChatModels,
  useDeleteMessage,
  useEditMessage,
  useRegenerate,
} from "../../queries/chat";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { type MenuItem } from "../../ui/menu";
import { TextArea } from "../../ui/text-field";
import { useOpenViewer } from "../viewer/link";
import { Actions, statsLine } from "./actions";
import { Markdown } from "./markdown";
import { useTapToShow } from "./tap-to-show";
import { Tool } from "./tool";
import { VersionSteps } from "./versions";

/** Reasoning folded away: "Thinking…" while it runs, then how long it took. */
export const Thinking = (props: { text: string; secs?: number }) => (
  <details class="group text-sm text-muted">
    <summary class="flex min-h-8 cursor-pointer list-none items-center gap-1 hover:text-foreground">
      <span class={{ "animate-pulse": props.secs === undefined }}>
        {props.secs === undefined ? "Thinking…" : `Thought for ${props.secs} s`}
      </span>
      <Icon of={ChevronDown} class="size-4 shrink-0 transition-transform group-open:rotate-180" />
    </summary>
    <p class="mt-1 border-l-2 border-border pl-3 whitespace-pre-wrap">{props.text}</p>
  </details>
);

/** An assistant message: its reasoning, text and tool calls, whose results arrive as tool messages. */
export function Reply(props: {
  id: string;
  message: ChatMessage;
  results: Map<string, string>;
  text: string;
  model?: string;
  routing: () => Routing;
  ends: boolean;
  last: boolean;
  /** After the last user message, so phones show its actions. */
  recent: boolean;
  busy: boolean;
  /** The reply's versions, which its first message carries. */
  versions?: ChatVersions;
  /** The call, as message:call, that shows the chat's media for runs whose results weren't kept. */
  lost?: string;
}) {
  const regenerate = useRegenerate();
  const tap = useTapToShow();
  const chatModels = useChatModels();
  const models = useModels();
  const meta = () => {
    const stats = props.message.stats;
    if (!stats) return undefined;
    const name =
      chatModels.data?.find((m) => m.id === stats.model)?.name ??
      modelName(models.data, stats.model);
    return statsLine(stats, name);
  };
  const regenerateWith = (): MenuItem => ({
    label: "Regenerate With",
    icon: <Icon of={RefreshCw} />,
    disabled: props.busy,
    items: (chatModels.data ?? []).map((m) => ({
      label: m.name,
      onSelect: () =>
        regenerate.mutate({
          id: props.id,
          model: m.id,
          messageId: props.message.id,
          routing: props.routing(),
        }),
    })),
  });
  return (
    <div class="group relative space-y-2" onClick={tap.toggle}>
      <Show when={thoughts[props.message.id]}>
        {(t) => <Thinking text={t().text} secs={t().secs} />}
      </Show>
      <Show when={props.message.content}>
        <Markdown text={props.message.content!} />
      </Show>
      <For each={props.message.tool_calls}>
        {(call) => (
          <Tool
            name={call.function.name}
            arguments={call.function.arguments}
            result={props.results.get(`${props.message.id}:${call.id}`)}
            chat={props.lost === `${props.message.id}:${call.id}` ? props.id : undefined}
          />
        )}
      </For>
      <Show when={props.ends && tap.shows(props.recent)}>
        <div class="flex flex-wrap items-center gap-x-2">
          <Show when={meta()}>
            <p class="text-xs text-muted">{meta()}</p>
          </Show>
          <Actions
            id={props.id}
            message={props.message}
            text={props.text}
            inline={!!meta()}
            busy={props.busy}
            extra={regenerateWith()}
          >
            <VersionSteps id={props.id} versions={props.versions} busy={props.busy} />
            <Show when={props.last}>
              <Button
                variant="ghost"
                size="sm"
                label="Regenerate"
                onClick={() =>
                  regenerate.mutate({ id: props.id, model: props.model, routing: props.routing() })
                }
              >
                <Icon of={RefreshCw} />
              </Button>
            </Show>
          </Actions>
        </div>
      </Show>
    </div>
  );
}

/** Your message; Edit answers it again as a new version, keeping this one. */
export function Mine(props: {
  id: string;
  message: ChatMessage;
  model?: string;
  routing: () => Routing;
  last: boolean;
  busy: boolean;
}) {
  const tap = useTapToShow();
  const openViewer = useOpenViewer();
  const [editing, setEditing] = createSignal(false);
  const edit = useEditMessage(() => setEditing(false));
  const [text, setText] = createSignal(() => props.message.content ?? "");
  const changed = () => !!text().trim() && text() !== (props.message.content ?? "");
  const cancel = () => {
    setEditing(false);
    edit.reset();
  };
  const save = () =>
    edit.mutate({
      id: props.id,
      message: props.message,
      content: text().trim(),
      model: props.model,
      routing: props.routing(),
    });
  return (
    <div class="group relative flex flex-col items-end gap-1" onClick={tap.toggle}>
      <Show when={props.message.images?.length}>
        <div class="flex max-w-[85%] flex-wrap justify-end gap-1">
          <For each={props.message.images}>
            {(id) => (
              <button
                type="button"
                aria-label="Open Image"
                onClick={() => openViewer({ id, kind: "image" }, props.message.images)}
                class="overflow-hidden rounded-md"
              >
                <img src={thumbUrl({ id })} alt="" class="size-24 object-cover" />
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show
        when={editing()}
        fallback={
          <>
            <Show when={props.message.content}>
              <p class="max-w-[85%] rounded-xl rounded-br-xs bg-default px-4 py-2 text-base whitespace-pre-wrap [overflow-wrap:anywhere] md:text-sm">
                {props.message.content}
              </p>
            </Show>
            <Show when={tap.shows(props.last)}>
              <Actions
                id={props.id}
                message={props.message}
                text={props.message.content ?? ""}
                align="end"
                busy={props.busy}
              >
                <VersionSteps id={props.id} versions={props.message.versions} busy={props.busy} />
                <Button
                  variant="ghost"
                  size="sm"
                  label="Edit"
                  disabled={props.busy}
                  onClick={() => setEditing(true)}
                >
                  <Icon of={Pencil} />
                </Button>
              </Actions>
            </Show>
          </>
        }
      >
        <div class="w-full max-w-[85%] space-y-2">
          <TextArea
            label="Edit Message"
            value={text()}
            onChange={setText}
            ref={(el) => requestAnimationFrame(() => el.focus())}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                cancel();
              } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && changed()) save();
            }}
            class="text-sm pointer-coarse:text-base"
          />
          <Show when={edit.error}>
            <p role="alert" class="text-sm text-danger">
              {edit.error!.message}
            </p>
          </Show>
          <div class="flex justify-end gap-2">
            <Button variant="tertiary" size="sm" onClick={cancel}>
              Cancel
            </Button>
            <Button size="sm" disabled={!changed() || edit.isPending} onClick={save}>
              Send
            </Button>
          </div>
        </div>
      </Show>
    </div>
  );
}

/**
 * A message waiting for the reply to end. Steer sends it into the reply at its next step, or
 * straight away when none is running; Remove drops it.
 */
export function Queued(props: { id: string; message: ChatMessage }) {
  const remove = useDeleteMessage();
  const steer = useMutation(() => ({
    mutationFn: () =>
      api.request("POST /api/plugins/chat/conversations/{id}/messages/{messageId}/steer", {
        params: { id: props.id, messageId: String(props.message.id) },
      }),
  }));
  return (
    <div class="flex flex-col items-end gap-1 opacity-60">
      <Show when={props.message.images?.length}>
        <div class="flex max-w-[85%] flex-wrap justify-end gap-1">
          <For each={props.message.images}>
            {(id) => <img src={thumbUrl({ id })} alt="" class="size-16 rounded-sm object-cover" />}
          </For>
        </div>
      </Show>
      <Show when={props.message.content}>
        <p class="max-w-[85%] rounded-xl rounded-br-xs bg-default px-4 py-2 text-base whitespace-pre-wrap [overflow-wrap:anywhere] md:text-sm">
          {props.message.content}
        </p>
      </Show>
      <div class="flex gap-0.5 text-muted">
        <Show when={props.message.queue !== "steer"}>
          <Button
            variant="ghost"
            size="sm"
            disabled={steer.isPending}
            onClick={() => steer.mutate()}
          >
            Steer
          </Button>
        </Show>
        <Button
          variant="ghost"
          size="sm"
          disabled={remove.isPending}
          onClick={() => remove.mutate({ id: props.id, messageId: props.message.id })}
        >
          Remove
        </Button>
      </div>
    </div>
  );
}
