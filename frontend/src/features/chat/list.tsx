import { useNavigate } from "@solidjs/router";
import { Ellipsis, Images, MessageSquarePlus, Pencil, Search, Trash2 } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";

import type { ChatConversation } from "../../api/types.gen";
import { dayLabel, timeLabel } from "../../lib/format";
import { chatItems, useChatModels, useChats } from "../../queries/chat";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { TextField } from "../../ui/text-field";
import { showConversations } from "../shell/pages";
import { current, setDeleting, setRenaming } from "./current";
import { setHandover } from "./links";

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
      onSelect: () => setDeleting(c),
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

/** Conversations newest first, searchable over titles and messages. */
export function ChatList(props: { open?: string }) {
  const [typed, setTyped] = createSignal("");
  const [q, setQ] = createSignal("");
  let timer = 0;
  const search = (v: string) => {
    setTyped(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => setQ(v.trim()), 250);
  };
  const openChat = useOpenChat();
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2">
      <div class="flex h-12 shrink-0 items-center gap-1">
        <h2 class="flex-1 text-base font-medium">Chats</h2>
        <Button variant="ghost" label="New Chat" class="-mr-2" onClick={() => openChat("new")}>
          <Icon of={MessageSquarePlus} />
        </Button>
      </div>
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
        class="-mx-2 min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2"
      >
        <Loading fallback={<LoadingState label="Loading Chats" />}>
          <Rows q={q()} open={props.open} />
        </Loading>
      </nav>
    </div>
  );
}

function Rows(props: { q: string; open?: string }) {
  const navigate = useNavigate();
  const openChat = useOpenChat();
  const chats = useChats(() => props.q);
  const chatModels = useChatModels();
  const models = useModels();
  const model = (id: string) =>
    chatModels.data.find((m) => m.id === id)?.name ?? modelName(models.data, id);
  return (
    <>
      <For
        each={chatItems(chats.data)}
        fallback={<Empty class="py-10">{props.q ? "No matches." : "No chats."}</Empty>}
      >
        {(c) => (
          <div class="group relative">
            <button
              type="button"
              onClick={() => openChat(c.id)}
              aria-current={c.id === (props.open ?? current()) ? "page" : undefined}
              class="flex min-h-14 w-full flex-col justify-center rounded-md px-2 py-2 pr-12 text-left hover:bg-default aria-[current]:bg-default md:min-h-12"
            >
              <span class="flex w-full items-baseline gap-2">
                <span class="min-w-0 flex-1 truncate text-base md:text-sm">{c.title}</span>
                <span class="text-xs text-muted tabular-nums">{when(c.updatedAt)}</span>
              </span>
              <span class="truncate text-xs text-muted">
                <Show when={c.status === "running"} fallback={model(c.model)}>
                  <span class="animate-pulse text-foreground">Replying…</span>
                </Show>
              </span>
            </button>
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
