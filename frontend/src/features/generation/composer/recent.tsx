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
import type { PromptField } from "studio-web";
import type { StorePromptRecord } from "studio-web/types";

import type { Action } from "../../../ui/actions";
import { ChipPopup } from "../../../ui/ChipPopup";
import { EmptyState } from "../../../ui/EmptyState";
import { icons } from "../../../ui/icons";
import { LoadingState } from "../../../ui/LoadingState";
import { plural } from "../../../ui/plural";
import { SearchInput } from "../../../ui/SearchInput";
import { setStanding } from "./assistStore";
import { getDraft, setPrompt, setSettings, useDraft } from "./draft";
import { useKeepRecent, useRecentChanges, useRecentPrompts } from "./recentData";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Each field's text in the draft, and how picking a recent one sets it. */
const fields = {
  negative: {
    read: () => getDraft().settings.negative_prompt ?? "",
    write: (text: string) => setSettings({ negative_prompt: text }),
  },
  prompt: {
    read: () => getDraft().prompt,
    write: (text: string) => {
      setStanding(null);
      setPrompt(text);
    },
  },
};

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
              {(record.pinned || record.uses > 1) && (
                <Text size="xs" c="dimmed">
                  {[record.pinned && "Liked", record.uses > 1 && plural(record.uses, "Use")]
                    .filter(Boolean)
                    .join(" · ")}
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
 * Recent for one field: the account's recent prompts or negative prompts, liked first,
 * searchable; picking one replaces the field's text.
 */
function RecentPopup({
  field,
  opened,
  setOpened,
  target,
}: {
  field: PromptField;
  opened: boolean;
  setOpened: (opened: boolean) => void;
  target: ReactNode;
}): ReactNode {
  const [query, setQuery] = useState("");
  const prompt = useDraft((draft) =>
    !opened ? "" : field === "prompt" ? draft.prompt : (draft.settings.negative_prompt ?? ""),
  );
  const recent = useRecentPrompts(field, query, opened);
  const { clear, forget, like, pin } = useRecentChanges(field);
  const keep = useKeepRecent();
  // The list is always shown, so Enter picks the selected option.
  const combobox = useCombobox({ opened });
  const prompts = recent.data ?? [];
  const current = prompts.find((record) => same(record.prompt, prompt));
  // A prompt no run has used yet is recorded as it's liked.
  const likeCurrent = () => {
    if (current) {
      if (!current.pinned) pin.mutate({ id: current.id, pinned: true });
    } else if (prompt.trim()) like.mutate(prompt);
  };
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
      tooltip={field === "prompt"}
      target={target}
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
        <Button
          variant="default"
          disabled={current ? current.pinned : !prompt.trim() || like.isPending}
          onClick={likeCurrent}
        >
          Like Current
        </Button>
      }
    >
      <Combobox
        store={combobox}
        onOptionSubmit={(id) => {
          const record = prompts.find((each) => String(each.id) === id);
          if (!record) return;
          if (fields[field].read() !== record.prompt) fields[field].write(record.prompt);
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

/** The composer's Recent, between Clear and Generate. */
export function RecentButton(): ReactNode {
  const [opened, setOpened] = useState(false);
  return (
    <RecentPopup
      field="prompt"
      opened={opened}
      setOpened={setOpened}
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
    />
  );
}

/** The negative prompt's Recent, a tool of its field anchored beside it. */
export function useNegativeRecent(): { action: Action; popup: ReactNode } {
  const [opened, setOpened] = useState(false);
  return {
    action: {
      icon: icons.history,
      id: "recent",
      label: "Recent",
      onClick: () => setOpened(true),
    },
    popup: <RecentPopup field="negative" opened={opened} setOpened={setOpened} target={<span />} />,
  };
}
