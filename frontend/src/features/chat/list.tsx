import { Trash2 } from "lucide";
import { Loading, onCleanup, Show } from "solid-js";

import type { ChatView } from "../../data/plugins/chat/queries";
import { useDismiss } from "../../lib/back";
import { persisted } from "../../lib/persisted";
import { createSearch } from "../../lib/search";
import { chatItems, useChatFamily, useChatModels, useChats } from "../../queries/chat";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { FilterMenu } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { byFamily } from "../../ui/menu-items";
import { SelectionBar } from "../../ui/selection-bar";
import { SidebarList } from "../../ui/sidebar";
import { SortMenu } from "../../ui/sort-menu";
import { SearchField } from "../../ui/text-field";
import { setDeleting } from "./current";
import { NewChat } from "./new-chat";
import { Rows } from "./rows";
import { exitSelecting, selected, selecting, setSelected } from "./selection";

let searchField: HTMLInputElement | undefined;
export const focusChatSearch = () => searchField?.focus();

const SORTS = [
  [{ value: "", label: "Recently Active" }],
  [
    { value: "newest", label: "Newest First" },
    { value: "oldest", label: "Oldest First" },
  ],
  [
    { value: "name", label: "Name A–Z" },
    { value: "nameReverse", label: "Name Z–A" },
  ],
];
const NO_FILTERS = { media: false, pinned: false, model: "" };
const [shown, setShown] = persisted("chat-list", { sort: "", ...NO_FILTERS });

/** Conversations with messages, latest change first, searchable over titles and messages. */
export function ChatList() {
  useDismiss(selecting, exitSelecting);
  const [typed, q, search] = createSearch();
  const view = (): ChatView => ({
    q: q() || undefined,
    sort: shown.sort || undefined,
    media: shown.media ? "true" : undefined,
    pinned: shown.pinned ? "true" : undefined,
    model: shown.model || undefined,
  });
  const chats = useChats(view);
  const all = () => chatItems(chats.data);
  const models = useChatModels(),
    family = useChatFamily();
  const filters = () => +shown.media + +shown.pinned + +!!shown.model;
  onCleanup(exitSelecting);
  return (
    <SidebarList
      label="Chats"
      search={
        <>
          <SearchField
            class="min-w-0 flex-1"
            label="Search Chats"
            ref={(el) => (searchField = el)}
            value={typed()}
            onChange={search}
          />
          <SortMenu
            groups={SORTS}
            value={shown.sort}
            fallback=""
            onChange={(sort) => setShown({ sort })}
          />
          <FilterMenu
            active={filters()}
            onReset={() => setShown(NO_FILTERS)}
            items={[
              {
                label: "Has Media",
                checked: shown.media,
                toggle: true,
                onSelect: () => setShown({ media: !shown.media }),
              },
              {
                label: "Pinned",
                checked: shown.pinned,
                toggle: true,
                onSelect: () => setShown({ pinned: !shown.pinned }),
              },
              {
                label: "Model",
                divider: true,
                hint: models.data?.find((m) => m.id === shown.model)?.name,
                items: [
                  {
                    label: "Any Model",
                    checked: !shown.model,
                    onSelect: () => setShown({ model: "" }),
                  },
                  ...byFamily(
                    (models.data ?? [])
                      .filter((m) => !m.member)
                      .map((m) => ({ ...m, family: family(m) })),
                    (m) => ({
                      label: m.name,
                      checked: shown.model === m.id,
                      onSelect: () => setShown({ model: m.id }),
                    }),
                  ),
                ],
              },
            ]}
          />
        </>
      }
      action={<NewChat />}
      footer={
        <Show when={selecting()}>
          {/* Held above the keyboard, or clear of the home indicator, while the list scrolls with the window. */}
          <div class="sticky bottom-(--kb) bg-background pb-[max(0px,calc(env(safe-area-inset-bottom)-var(--kb)))]">
            <SelectionBar
              inline
              count={selected().size}
              onExit={exitSelecting}
              select={[
                {
                  label: "All",
                  onSelect: () => setSelected(new Set(all().map((c) => c.id))),
                },
                { label: "None", onSelect: () => setSelected(new Set<string>()) },
              ]}
            >
              <Show when={selected().size}>
                <Button
                  variant="ghost"
                  size="sm"
                  class="shrink-0 text-danger"
                  disabled={all().some((c) => selected().has(c.id) && c.status === "running")}
                  onClick={() => setDeleting(all().filter((c) => selected().has(c.id)))}
                >
                  <Icon of={Trash2} />
                  Delete
                </Button>
              </Show>
            </SelectionBar>
          </div>
        </Show>
      }
    >
      <Loading fallback={<LoadingState label="Loading Chats" />}>
        <Rows view={view()} onReset={filters() ? () => setShown(NO_FILTERS) : undefined} />
      </Loading>
    </SidebarList>
  );
}
