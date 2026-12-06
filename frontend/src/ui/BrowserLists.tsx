import { ActionIcon, Button, Text } from "@mantine/core";
import { ChevronLeft } from "lucide-react";
import { useState } from "react";

import { ChipPopup } from "./ChipPopup";
import { DataTable } from "./DataTable";
import { icons } from "./icons";
import { ChosenMark } from "./NameWithFlags";
import { TableRecord } from "./TableRecord";

/** A saved place in a list: a subreddit, a user, a creator or a search. */
interface BrowserListEntry {
  id: string;
  name: string;
  /** The page shows it. */
  current?: boolean;
  onOpen: () => void;
  onRemove: () => void;
}

/**
 * A browser's list of saved places, such as a feed's subreddits or the bookmarked creators. One
 * without `entries` is a place itself (Front Page); one with `onOpen` also opens as a whole (a
 * feed), in its account's view.
 */
export interface BrowserList {
  id: string;
  name: string;
  current?: boolean;
  entries?: BrowserListEntry[];
  onOpen?: () => void;
  /** Its record actions while it is open, such as Edit and Remove, which close the lists. */
  actions?: ListAction[];
}
type ListAction = { label: string; color?: "red"; onClick: () => void };

/**
 * A browser's Lists: the lists, each opening to its entries with
 * Remove and Back to Lists; a list that opens as a whole has Open, here and beside it in the lists.
 * `leading` adds a list (New Feed).
 */
export function BrowserLists({
  lists,
  pending = false,
  leading,
}: {
  lists: BrowserList[];
  /** A change is saving, so nothing else can change. */
  pending?: boolean;
  leading?: ListAction;
}) {
  const [opened, setOpened] = useState(false);
  const [listId, setListId] = useState<string>();
  const list = lists.find(({ id }) => id === listId);
  const open = (action: () => void) => {
    action();
    setOpened(false);
    setListId(undefined);
  };
  const button = ({ label, color, onClick }: ListAction) => (
    <Button
      key={label}
      variant="subtle"
      color={color ?? "gray"}
      size="compact-sm"
      disabled={pending}
      onClick={() => open(onClick)}
    >
      {label}
    </Button>
  );
  return (
    <ChipPopup
      title={list?.name ?? "Lists"}
      detail={
        list?.entries && (
          <Text size="sm" c="dimmed">
            {list.entries.length}
          </Text>
        )
      }
      tooltip="Lists"
      opened={opened}
      onOpenedChange={(next) => {
        setOpened(next);
        if (!next) setListId(undefined);
      }}
      position="bottom-end"
      actions={
        list && (
          <>
            {list.actions?.map(button)}
            <Button
              variant="subtle"
              color="gray"
              size="compact-sm"
              leftSection={<ChevronLeft size={14} />}
              onClick={() => setListId(undefined)}
            >
              Back to Lists
            </Button>
          </>
        )
      }
      leading={
        !list &&
        leading && (
          <Button variant="default" disabled={pending} onClick={() => open(leading.onClick)}>
            {leading.label}
          </Button>
        )
      }
      primary={list?.onOpen && <Button onClick={() => open(list.onOpen!)}>Open</Button>}
      target={
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label="Lists"
          onClick={() => setOpened(!opened)}
        >
          <icons.bookmarks size={18} />
        </ActionIcon>
      }
    >
      {list?.entries ? (
        <DataTable
          label={list.name}
          rows={list.entries}
          rowKey={(entry) => entry.id}
          rowName={(entry) => entry.name}
          compact
          empty="Nothing saved."
          columns={[
            {
              key: "name",
              header: "Name",
              main: true,
              cell: (entry) => (
                <TableRecord
                  name={entry.name}
                  flags={entry.current && <ChosenMark chosen />}
                  onOpen={() => open(entry.onOpen)}
                />
              ),
            },
            {
              key: "remove",
              header: "",
              cell: (entry) => (
                <Button
                  variant="subtle"
                  color="gray"
                  size="compact-sm"
                  aria-label={`Remove ${entry.name}`}
                  disabled={pending}
                  onClick={entry.onRemove}
                >
                  Remove
                </Button>
              ),
            },
          ]}
        />
      ) : (
        <DataTable
          label="Lists"
          rows={lists}
          rowKey={(row) => row.id}
          rowName={(row) => row.name}
          compact
          empty="No lists."
          columns={[
            {
              key: "name",
              header: "Name",
              main: true,
              cell: (row) => (
                <TableRecord
                  name={row.name}
                  flags={row.current && <ChosenMark chosen />}
                  onOpen={() => (row.entries ? setListId(row.id) : row.onOpen && open(row.onOpen))}
                />
              ),
            },
            {
              key: "open",
              header: "",
              cell: (row) =>
                row.entries &&
                row.onOpen && (
                  <Button
                    variant="subtle"
                    color="gray"
                    size="compact-sm"
                    aria-label={`Open ${row.name}`}
                    onClick={() => open(row.onOpen!)}
                  >
                    Open
                  </Button>
                ),
            },
          ]}
        />
      )}
    </ChipPopup>
  );
}
