import { useNavigate } from "@solidjs/router";
import {
  Check,
  Ellipsis,
  Images,
  MessageSquarePlus,
  Pencil,
  Search,
  SquareCheck,
  Trash2,
} from "lucide";
import { createSignal, For, Loading, onCleanup, Show } from "solid-js";

import type { ChatConversation } from "../../api/types.gen";
import { dayLabel, timeLabel } from "../../lib/format";
import { chatItems, useChatModels, useChats } from "../../queries/chat";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { SelectionBar } from "../../ui/selection-bar";
import { TextField } from "../../ui/text-field";
import { showConversations } from "../shell/pages";
import { current, setDeleting, setRenaming } from "./current";
import { setHandover } from "./links";
import {
  exitSelecting,
  selected,
  selecting,
  setSelected,
  setSelecting,
  toggleSelected,
} from "./selection";
import { useIsUnread } from "./unread";

/** A conversation's menu, shared by its list row and the thread header. */
export function chatMenu(c: ChatConversation, navigate: (to: string) => void): MenuItem[] {
  return [
    {
      label: "Results From This Chat",
      icon: <Icon of={Images} />,
      onSelect: () => navigate(`/images?origin=chat&origin-ref=${c.id}`),
    },
    {
      label: "Rename…",
      icon: <Icon of={Pencil} />,
      onSelect: () => setRenaming(c),
    },
    {
      label: "Delete",
      icon: <Icon of={Trash2} />,
      danger: true,
      onSelect: () => setDeleting([c]),
    },
  ];
}

/** Today's time, else the day. */
const when = (t: number) => (dayLabel(t) === "Today" ? timeLabel(t) : dayLabel(t));

/** Opens a chat at its address, dropping any draft handed over for a new one. */
export function useOpenChat() {
  const navigate = useNavigate();
  return (id: string) => {
    setHandover(undefined);
    navigate(`/chat/${id}`);
    showConversations(false);
  };
}

/** Select and New Chat, in the list's header on desktop and the sheet's on phones. */
export function ChatTools() {
  const openChat = useOpenChat();
  return (
    <>
      <Button
        variant={selecting() ? "secondary" : "ghost"}
        label="Select"
        onClick={() => (selecting() ? exitSelecting() : setSelecting(true))}
      >
        <Icon of={SquareCheck} />
      </Button>
      <Button variant="ghost" label="New Chat" onClick={() => openChat("new")}>
        <Icon of={MessageSquarePlus} />
      </Button>
    </>
  );
}

/** Conversations newest first, searchable over titles and messages; the sheet gives phones its title and tools. */
export function ChatList(props: { open?: string; sheet?: boolean }) {
  const [typed, setTyped] = createSignal("");
  const [q, setQ] = createSignal("");
  let timer = 0;
  const search = (v: string) => {
    setTyped(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => setQ(v.trim()), 250);
  };
  const chats = useChats(() => q());
  const all = () => chatItems(chats.data);
  onCleanup(exitSelecting);
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2">
      <Show when={!props.sheet}>
        <div class="flex h-9 shrink-0 items-center gap-1 pl-1">
          <h2 class="flex-1 text-base font-medium">Chats</h2>
          <ChatTools />
        </div>
      </Show>
      <TextField
        label="Search Chats"
        hideLabel
        value={typed()}
        onChange={search}
        placeholder="Search Chats"
        icon={<Icon of={Search} />}
        class="[&_input]:text-base md:[&_input]:text-sm"
      />
      <nav
        aria-label="Chats"
        class="-mx-2 flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain px-2"
      >
        <Loading fallback={<LoadingState label="Loading Chats" />}>
          <Rows q={q()} open={props.open} />
        </Loading>
      </nav>
      <Show when={selecting()}>
        <SelectionBar
          inline
          count={selected().size}
          onExit={exitSelecting}
          select={[
            { label: "All", onSelect: () => setSelected(new Set(all().map((c) => c.id))) },
            { label: "None", onSelect: () => setSelected(new Set<string>()) },
          ]}
        >
          <Show when={selected().size}>
            <Button
              variant="ghost"
              size="sm"
              class="shrink-0 text-danger"
              onClick={() => setDeleting(all().filter((c) => selected().has(c.id)))}
            >
              <Icon of={Trash2} />
              Delete
            </Button>
          </Show>
        </SelectionBar>
      </Show>
    </div>
  );
}

function Rows(props: { q: string; open?: string }) {
  const navigate = useNavigate();
  const openChat = useOpenChat();
  const chats = useChats(() => props.q);
  const chatModels = useChatModels();
  const models = useModels();
  const isUnread = useIsUnread();
  const model = (id: string) =>
    chatModels.data.find((m) => m.id === id)?.name ?? modelName(models.data, id);
  return (
    <>
      <For
        each={chatItems(chats.data)}
        fallback={<Empty>{props.q ? "No matches." : "No chats."}</Empty>}
      >
        {(c) => (
          <div class="group relative">
            <button
              type="button"
              onClick={() => (selecting() ? toggleSelected(c.id) : openChat(c.id))}
              aria-pressed={selecting() ? (selected().has(c.id) ? "true" : "false") : undefined}
              aria-current={!selecting() && c.id === (props.open ?? current()) ? "page" : undefined}
              class={[
                "flex min-h-14 w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-default aria-[current]:bg-default aria-pressed:bg-default md:min-h-12",
                selecting() ? "pr-2" : "pr-12",
              ]}
            >
              <Show when={selecting()}>
                <span
                  class={[
                    "grid size-5 shrink-0 place-items-center rounded-full border-2",
                    selected().has(c.id)
                      ? "tick border-accent bg-accent text-accent-foreground"
                      : "border-muted",
                  ]}
                >
                  <Show when={selected().has(c.id)}>
                    <Icon of={Check} class="size-3" />
                  </Show>
                </span>
              </Show>
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="flex w-full items-baseline gap-2">
                  <span
                    class={[
                      "min-w-0 flex-1 truncate text-base md:text-sm",
                      { "font-semibold": isUnread(c) },
                    ]}
                  >
                    {c.title}
                  </span>
                  <Show when={isUnread(c)}>
                    <span class="size-2 shrink-0 self-center rounded-full bg-brand" />
                    <span class="sr-only">Unread</span>
                  </Show>
                  <span class="text-xs text-muted tabular-nums">{when(c.updatedAt)}</span>
                </span>
                <span class="truncate text-xs text-muted">
                  <Show when={c.status === "running"} fallback={model(c.model)}>
                    <span class="animate-pulse text-foreground">Replying…</span>
                  </Show>
                </span>
              </span>
            </button>
            <Show when={!selecting()}>
              <div class="absolute top-1/2 right-1 -translate-y-1/2 md:[@media(hover:hover)]:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 md:has-[[aria-expanded=true]]:opacity-100">
                <Menu
                  trigger={(t) => (
                    <Button {...t} variant="ghost" size="sm" label={`${c.title} Menu`}>
                      <Icon of={Ellipsis} />
                    </Button>
                  )}
                  items={chatMenu(c, navigate)}
                />
              </div>
            </Show>
          </div>
        )}
      </For>
      <Show when={chats.hasNextPage}>
        <Button
          variant="ghost"
          class="w-full"
          disabled={chats.isFetchingNextPage}
          onClick={() => void chats.fetchNextPage()}
        >
          Load More
        </Button>
      </Show>
    </>
  );
}
