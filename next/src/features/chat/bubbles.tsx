import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Check, Copy, Ellipsis, GitFork, Pencil, RefreshCw } from "lucide";
import { createSignal, For, Show } from "solid-js";
import type { ChatMessage, ChatStats } from "studio-web/types";

import { thumbUrl } from "../../api/media";
import { copy } from "../../lib/clipboard";
import { count } from "../../lib/format";
import {
  thoughts,
  useChatModels,
  useEditMessage,
  useForkChat,
  useRegenerate,
} from "../../queries/chat";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { TextArea } from "../../ui/text-field";
import { viewerPath } from "../viewer/link";
import { useOpenChat } from "./list";
import { Markdown } from "./markdown";
import { Tool } from "./tool";

/** Reasoning folded away: "Thinking…" while it runs, then how long it took. */
export const Thinking = (props: { text: string; secs?: number }) => (
  <details class="group text-sm text-muted">
    <summary class="flex min-h-8 cursor-pointer list-none items-center gap-1 hover:text-foreground">
      <span class={{ "animate-pulse": props.secs === undefined }}>
        {props.secs === undefined ? "Thinking…" : `Thought for ${props.secs} s`}
      </span>
    </summary>
    <p class="mt-1 border-l-2 border-border pl-3 whitespace-pre-wrap">{props.text}</p>
  </details>
);

/** "Model · 42 tok/s · 812 tokens · 0.4 s to first token", leaving out what wasn't measured. */
function statsLine(stats: ChatStats, model: string) {
  const writing = (stats.durationMs - (stats.firstTokenMs ?? 0)) / 1000;
  const speed = stats.outputTokens / writing;
  return [
    model,
    writing > 0 &&
      stats.outputTokens > 1 &&
      `${speed < 10 ? speed.toFixed(1) : Math.round(speed)} tok/s`,
    count(stats.outputTokens, "token"),
    stats.firstTokenMs && `${(stats.firstTokenMs / 1000).toFixed(1)} s to first token`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Copy, the given actions and the message's menu; on desktop they show on hover, below the message unless `inline`. */
function Actions(props: {
  id: string;
  message: ChatMessage;
  text: string;
  align?: "end";
  inline?: boolean;
  children?: JSX.Element;
}) {
  const [copied, setCopied] = createSignal(false);
  const fork = useForkChat(useOpenChat());
  const menu = (): MenuItem[] => [
    {
      label: "Fork Chat Here",
      icon: <Icon of={GitFork} />,
      disabled: fork.isPending,
      onSelect: () => fork.mutate({ id: props.id, messageId: props.message.id }),
    },
  ];
  return (
    <div
      class={[
        "flex gap-0.5 text-muted md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100",
        !props.inline && "md:absolute md:top-full md:z-10",
        props.align === "end" ? "md:right-0" : "md:left-0",
      ]}
    >
      <Button
        variant="ghost"
        size="sm"
        label={copied() ? "Copied" : "Copy"}
        onClick={() => {
          void copy(props.text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        <Icon of={copied() ? Check : Copy} />
      </Button>
      {props.children}
      <Menu
        label="Message Menu"
        placement={props.align === "end" ? "bottom-end" : "bottom-start"}
        trigger={(t) => (
          <Button {...t} variant="ghost" size="sm" label="More">
            <Icon of={Ellipsis} />
          </Button>
        )}
        items={menu()}
      />
    </div>
  );
}

/** An assistant message: its reasoning, text and tool calls, whose results arrive as tool messages. */
export function Reply(props: {
  id: string;
  message: ChatMessage;
  results: Map<string, string>;
  text: string;
  model?: string;
  ends: boolean;
  last: boolean;
}) {
  const regenerate = useRegenerate();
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
  return (
    <div class="group relative space-y-2">
      <Show when={thoughts[props.message.id]}>
        {(t) => <Thinking text={t().text} secs={t().secs} />}
      </Show>
      <Show when={props.message.content}>
        <Markdown text={props.message.content!} />
      </Show>
      <For each={props.message.tool_calls}>
        {(call) => <Tool name={call.function.name} result={props.results.get(call.id)} />}
      </For>
      <Show when={props.ends}>
        <div class="flex flex-wrap items-center gap-x-2">
          <Show when={meta()}>
            <p class="text-xs text-muted">{meta()}</p>
          </Show>
          <Actions id={props.id} message={props.message} text={props.text} inline={!!meta()}>
            <Show when={props.last}>
              <Button
                variant="ghost"
                size="sm"
                label="Regenerate"
                onClick={() => regenerate.mutate({ id: props.id, model: props.model })}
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

/** Your message; Edit replaces it and everything after it. */
export function Mine(props: { id: string; message: ChatMessage; model?: string; busy: boolean }) {
  const navigate = useNavigate();
  const [editing, setEditing] = createSignal(false);
  const edit = useEditMessage(() => setEditing(false));
  const [text, setText] = createSignal(() => props.message.content ?? "");
  const save = () =>
    edit.mutate({
      id: props.id,
      message: props.message,
      content: text().trim(),
      model: props.model,
    });
  return (
    <div class="group relative flex flex-col items-end gap-1">
      <Show when={props.message.images?.length}>
        <div class="flex max-w-[85%] flex-wrap justify-end gap-1">
          <For each={props.message.images}>
            {(id) => (
              <button
                type="button"
                aria-label="Open Image"
                onClick={() => navigate(viewerPath({ id, kind: "image" }))}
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
            <Actions
              id={props.id}
              message={props.message}
              text={props.message.content ?? ""}
              align="end"
            >
              <Button
                variant="ghost"
                size="sm"
                label="Edit"
                isDisabled={props.busy}
                onClick={() => setEditing(true)}
              >
                <Icon of={Pencil} />
              </Button>
            </Actions>
          </>
        }
      >
        <div class="w-full max-w-[85%] space-y-2">
          <TextArea
            label="Edit Message"
            value={text()}
            onChange={setText}
            class="text-base md:text-sm"
          />
          <Show when={edit.error}>
            <p role="alert" class="text-sm text-danger">
              {edit.error!.message}
            </p>
          </Show>
          <div class="flex justify-end gap-2">
            <Button
              variant="tertiary"
              size="sm"
              onClick={() => {
                setEditing(false);
                edit.reset();
              }}
            >
              Cancel
            </Button>
            <Button size="sm" isDisabled={!text().trim() || edit.isPending} onClick={save}>
              Send
            </Button>
          </div>
        </div>
      </Show>
    </div>
  );
}
