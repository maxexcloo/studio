import { Trash2 } from "lucide";
import { Loading, onCleanup, Show } from "solid-js";

import { assistantKeys } from "../../data/core";
import type { ChatView } from "../../data/plugins/chat/queries";
import { useDismiss } from "../../lib/back";
import { persisted } from "../../lib/persisted";
import { createSearch } from "../../lib/search";
import { useChatFamily, useChatModels } from "../../queries/assistant";
import { chatItems, useChats } from "../../queries/chat";
import { queryClient } from "../../queries/client";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { FilterFacets, ModelChoices } from "../../ui/filter-facets";
import { FilterPopup } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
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
  [
    { value: "", label: "Recently Active" },
    { value: "activeReverse", label: "Least Recently Active" },
  ],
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
  const facets = () => chats.data?.pages[0]?.facets;
  const models = useChatModels(),
    family = useChatFamily();
  const chatModels = () => {
    const used = new Set(facets()?.models ?? []);
    return (models.data ?? [])
      .filter((m) => !m.member && (used.has(m.id) || (shown.model && m.id === shown.model)))
      .map((m) => ({ ...m, family: family(m) }));
  };
  const showMedia = () => !!facets()?.hasMedia || shown.media;
  const showModels = () => chatModels().length > 1 || !!shown.model;
  const showPinned = () => !!facets()?.hasPinned || shown.pinned;
  const filters = () => +shown.media + +shown.pinned + +!!shown.model;
  const hasFilters = () => showMedia() || showModels() || showPinned();
  onCleanup(exitSelecting);
  return (
    <SidebarList
      label="Chats"
      place="chat:list"
      onRefresh={() =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: ["plugin", "chat"] }),
          queryClient.invalidateQueries({ queryKey: assistantKeys.models }),
        ])
      }
      search={
        <SearchField
          class="min-w-0 flex-1"
          label="Search Chats"
          ref={(el) => (searchField = el)}
          value={typed()}
          onChange={search}
        />
      }
      sort={
        <SortMenu
          groups={SORTS}
          value={shown.sort}
          fallback=""
          onChange={(sort) => setShown({ sort })}
        />
      }
      filters={
        <FilterPopup
          active={filters()}
          disabled={!hasFilters() && !filters()}
          onReset={() => setShown(NO_FILTERS)}
        >
          <Show when={showMedia()}>
            <FilterFacets
              facets={[
                {
                  title: "Media",
                  value: shown.media ? "yes" : "",
                  options: [{ value: "yes", label: "Has Media" }],
                  onChange: (v) => setShown({ media: !!v }),
                },
              ]}
            />
          </Show>
          <Show when={showModels()}>
            <ModelChoices
              value={shown.model}
              models={chatModels()}
              onChange={(model) => setShown({ model })}
            />
          </Show>
          <Show when={showPinned()}>
            <FilterFacets
              facets={[
                {
                  title: "Pinned",
                  value: shown.pinned ? "yes" : "",
                  options: [{ value: "yes", label: "Pinned" }],
                  onChange: (v) => setShown({ pinned: !!v }),
                },
              ]}
            />
          </Show>
        </FilterPopup>
      }
      primary={<NewChat />}
      footer={
        <Show when={selecting()}>
          {/* Held above the keyboard, or clear of the home indicator, while the list scrolls with the window. */}
          <div class="pointer-events-none sticky bottom-(--kb) z-(--layer-raised) pb-[max(--spacing(3),calc(env(safe-area-inset-bottom)-var(--kb)))]">
            <SelectionBar
              inline
              count={selected().size}
              onExit={exitSelecting}
              total={all().length}
              onAll={() => setSelected(new Set(all().map((c) => c.id)))}
            >
              <Show when={selected().size}>
                <Button
                  variant="ghost"
                  size="sm"
                  label="Delete"
                  class="shrink-0"
                  tone="danger"
                  disabled={all().some((c) => selected().has(c.id) && c.status === "running")}
                  onClick={() => setDeleting(all().filter((c) => selected().has(c.id)))}
                >
                  <Icon of={Trash2} />
                </Button>
              </Show>
            </SelectionBar>
          </div>
        </Show>
      }
    >
      <Loading fallback={<LoadingState label="Loading Chats" />}>
        <Rows view={view()} filtered={!!filters()} />
      </Loading>
    </SidebarList>
  );
}
