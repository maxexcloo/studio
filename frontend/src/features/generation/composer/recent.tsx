import {
  ActionIcon,
  Alert,
  Button,
  Combobox,
  Group,
  ScrollArea,
  Stack,
  Switch,
  Text,
  Tooltip,
  useCombobox,
} from "@mantine/core";
import { type ReactNode, useEffect, useState } from "react";
import type { StorePromptRecord } from "studio-web/types";

import type { Action } from "../../../ui/actions";
import { ChipPopup } from "../../../ui/ChipPopup";
import { EmptyState } from "../../../ui/EmptyState";
import { icons } from "../../../ui/icons";
import { LoadingState } from "../../../ui/LoadingState";
import { SearchInput } from "../../../ui/SearchInput";
import { setStanding } from "./assistStore";
import { getDraft, setPrompt, useDraft } from "./draft";
import { useKeepRecent, useRecentChanges, useRecentPrompts } from "./recentData";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function RecentOptions({
  prompts,
  search,
  onPin,
  onForget,
}: {
  prompts: StorePromptRecord[];
  search: boolean;
  onPin: (record: StorePromptRecord) => void;
  onForget: (record: StorePromptRecord) => void;
}) {
  return (
    <ScrollArea.Autosize mah="min(45dvh, 400px)">
      <Combobox.Options aria-label="Recent">
        {prompts.map((record) => (
          <Group key={record.id} gap={4} wrap="nowrap">
            <Combobox.Option
              value={String(record.id)}
              py="xs"
              px="xs"
              flex={1}
              miw={0}
              aria-label={`Use Prompt: ${record.prompt}`}
            >
              <Text size="sm" lineClamp={3}>
                {record.prompt}
              </Text>
              {record.pinned && (
                <Text size="xs" c="dimmed">
                  Liked
                </Text>
              )}
            </Combobox.Option>
            <Tooltip label="Like Prompt">
              <ActionIcon
                aria-label="Like Prompt"
                aria-pressed={record.pinned}
                variant={record.pinned ? "light" : "subtle"}
                color={record.pinned ? undefined : "gray"}
                onClick={() => onPin(record)}
              >
                <icons.like size={16} fill={record.pinned ? "currentColor" : "none"} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label="Forget Prompt">
              <ActionIcon
                aria-label="Forget Prompt"
                color="gray"
                variant="subtle"
                onClick={() => onForget(record)}
              >
                <icons.delete size={16} />
              </ActionIcon>
            </Tooltip>
          </Group>
        ))}
        {!prompts.length && (
          <EmptyState fill>{search ? "No matches." : "No saved prompts."}</EmptyState>
        )}
      </Combobox.Options>
    </ScrollArea.Autosize>
  );
}

/**
 * The composer's Recent, between Clear and Generate: the account's recent prompts, liked first,
 * searchable; picking one replaces the prompt.
 */
export function RecentButton(): ReactNode {
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const prompt = useDraft((draft) => (opened ? draft.prompt : ""));
  const recent = useRecentPrompts(query, opened);
  const { clear, forget, pin } = useRecentChanges();
  const keep = useKeepRecent();
  // The list is always shown, so Enter picks the selected option.
  const combobox = useCombobox({ opened });
  const prompts = recent.data ?? [];
  const current = prompts.find((record) => same(record.prompt, prompt));
  // Only a prompt Studio has recorded can be liked; a new one is recorded once it runs.
  const likeCurrent = () =>
    current && !current.pinned && pin.mutate({ id: current.id, pinned: true });
  const optionsKey = prompts.map((record) => record.id).join(",");
  const selectFirstOption = combobox.selectFirstOption;
  useEffect(() => {
    if (opened) selectFirstOption();
  }, [opened, optionsKey, selectFirstOption]);
  return (
    <ChipPopup
      title="Recent"
      position="top-end"
      opened={opened}
      onOpenedChange={(next) => {
        setOpened(next);
        if (!next) setQuery("");
      }}
      tooltip
      target={
        <ActionIcon
          type="button"
          variant="subtle"
          color="gray"
          aria-label="Recent"
          onClick={() => setOpened(!opened)}
        >
          <icons.history size={18} />
        </ActionIcon>
      }
      onClear={() => clear.mutate()}
      clearDisabled={!prompts.some((record) => !record.pinned)}
      actions={
        <Switch
          // Remounts once loaded so the saved state appears without the thumb sliding.
          key={keep.loaded ? "loaded" : "loading"}
          size="sm"
          label="Keep"
          aria-label="Keep Recent Prompts"
          checked={Boolean(keep.keep)}
          disabled={!keep.loaded}
          onChange={(event) => keep.change.mutate(event.currentTarget.checked)}
        />
      }
      leading={
        <Button variant="default" disabled={!current || current.pinned} onClick={likeCurrent}>
          Like Current
        </Button>
      }
    >
      <Combobox
        store={combobox}
        onOptionSubmit={(id) => {
          const record = prompts.find((each) => String(each.id) === id);
          if (!record) return;
          setStanding(null);
          if (getDraft().prompt !== record.prompt) setPrompt(record.prompt);
          setOpened(false);
          setQuery("");
        }}
      >
        <Stack
          flex={1}
          gap="sm"
          mih={0}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              likeCurrent();
            }
          }}
        >
          <Combobox.EventsTarget>
            <SearchInput
              aria-label="Search Prompt History"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onClear={() => setQuery("")}
              data-autofocus
            />
          </Combobox.EventsTarget>
          {recent.isPending ? (
            <LoadingState label="Loading Prompt History" fill />
          ) : recent.error ? (
            <Alert color="red">{recent.error.message}</Alert>
          ) : (
            <RecentOptions
              prompts={prompts}
              search={Boolean(query.trim())}
              onPin={(record) => pin.mutate({ id: record.id, pinned: !record.pinned })}
              onForget={(record) => forget.mutate(record.id)}
            />
          )}
        </Stack>
      </Combobox>
    </ChipPopup>
  );
}

/**
 * The negative prompt's Recent. Studio records only run prompts, not negative prompts, so the
 * negative prompt offers none.
 */
export function useNegativeRecent(): { action?: Action; popup?: ReactNode } {
  return {};
}
