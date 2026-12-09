import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Check, Copy, Pencil, RefreshCw } from "lucide";
import { createSignal, For, Match, Show, Switch } from "solid-js";
import type { ChatMessage } from "studio-web/types";

import { thumbUrl } from "../../api/media";
import { copy } from "../../lib/clipboard";
import { live, thoughts, useChat, useEditMessage, useRegenerate } from "../../queries/chat";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { TextArea } from "../../ui/text-field";
import { viewerPath } from "../viewer/link";
import { Markdown } from "./markdown";
import { ToolResult } from "./tool";

/** A conversation's messages, the reply being written, and the line where the model's memory starts. */
export function Messages(props: { id: string }) {
  const chat = useChat(() => props.id);
  const messages = () => chat.data.messages ?? [];
  const lastReply = () => messages().findLast((m) => m.role === "assistant" && m.content)?.id;
  const replying = () => chat.data.conversation.status === "replying";
  return (
    <>
      <For each={messages()}>
        {(m) => (
          <>
            <Show when={m.id === chat.data.conversation.contextFrom}>
              <div
                role="separator"
                class="flex items-center gap-3 text-xs text-muted before:h-px before:flex-1 before:bg-separator after:h-px after:flex-1 after:bg-separator"
              >
                Earlier messages are past what the model remembers
              </div>
            </Show>
            <Switch>
              <Match when={m.role === "user"}>
                <Mine id={props.id} message={m} busy={replying()} />
              </Match>
              <Match when={m.role === "tool"}>
                <ToolResult message={m} />
              </Match>
              <Match when={m.role === "assistant" && m.content}>
                <Reply id={props.id} message={m} last={m.id === lastReply() && !replying()} />
              </Match>
            </Switch>
          </>
        )}
      </For>
      <Show when={live[props.id]}>
        {(r) => (
          <div class="space-y-2">
            <Show when={r().thinking}>
              <Thinking text={r().thinking} secs={r().thought} />
            </Show>
            <Show
              when={r().text}
              fallback={
                <Show when={!r().thinking}>
                  <p class="animate-pulse text-sm text-muted">Thinking…</p>
                </Show>
              }
            >
              <Markdown text={r().text} />
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}

/** Reasoning folded away: "Thinking…" while it runs, then how long it took. */
const Thinking = (props: { text: string; secs?: number }) => (
  <details class="group text-sm text-muted">
    <summary class="flex min-h-8 cursor-pointer list-none items-center gap-1 hover:text-foreground">
      <span class={{ "animate-pulse": props.secs === undefined }}>
        {props.secs === undefined ? "Thinking…" : `Thought for ${props.secs} s`}
      </span>
    </summary>
    <p class="mt-1 border-l-2 border-border pl-3 whitespace-pre-wrap">{props.text}</p>
  </details>
);

function Actions(props: { text: string; children?: JSX.Element }) {
  const [copied, setCopied] = createSignal(false);
  return (
    <div class="flex gap-0.5 text-muted md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100">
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
    </div>
  );
}

function Reply(props: { id: string; message: ChatMessage; last: boolean }) {
  const regenerate = useRegenerate();
  return (
    <div class="group space-y-1">
      <Show when={thoughts[props.message.id]}>
        {(t) => <Thinking text={t().text} secs={t().secs} />}
      </Show>
      <Markdown text={props.message.content ?? ""} />
      <Actions text={props.message.content ?? ""}>
        <Show when={props.last}>
          <Button
            variant="ghost"
            size="sm"
            label="Regenerate"
            onClick={() => regenerate.mutate(props.id)}
          >
            <Icon of={RefreshCw} />
          </Button>
        </Show>
      </Actions>
    </div>
  );
}

/** Your message; Edit replaces it and everything after it. */
function Mine(props: { id: string; message: ChatMessage; busy: boolean }) {
  const navigate = useNavigate();
  const edit = useEditMessage();
  const [editing, setEditing] = createSignal(false);
  const [text, setText] = createSignal(() => props.message.content ?? "");
  const save = () => {
    setEditing(false);
    edit.mutate({ id: props.id, message: props.message, content: text() });
  };
  return (
    <div class="group flex flex-col items-end gap-1">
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
          <p class="max-w-[85%] rounded-xl rounded-br-xs bg-default px-4 py-2 text-base whitespace-pre-wrap [overflow-wrap:anywhere] md:text-sm">
            {props.message.content}
          </p>
        }
      >
        <div class="w-full max-w-[85%] space-y-2">
          <TextArea
            label="Edit Message"
            value={text()}
            onChange={setText}
            class="text-base md:text-sm"
          />
          <div class="flex justify-end gap-2">
            <Button variant="tertiary" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button size="sm" isDisabled={!text().trim()} onClick={save}>
              Send
            </Button>
          </div>
        </div>
      </Show>
      <Show when={!editing()}>
        <Actions text={props.message.content ?? ""}>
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
      </Show>
    </div>
  );
}
