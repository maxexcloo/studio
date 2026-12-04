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
import {
  type QueryClient,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ReactNode, memo, useCallback, useEffect, useMemo, useState } from "react";

import { plural } from "../../../../shared/plural";
import { api, post } from "../../api";
import type { Action } from "../../ui/ActionBar";
import { ChipPopup } from "../../ui/ChipPopup";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { SearchInput } from "../../ui/SearchInput";

type PromptKind = "positive" | "negative";
interface PromptEntry {
  text: string;
  at: string;
  uses: number;
  liked?: boolean;
}
interface HistoryData {
  prompts: PromptEntry[];
  enabled: boolean;
}
type HistoryEdit =
  | { action: "like"; text: string; liked: boolean }
  | { action: "forget"; text: string }
  | { action: "clear" };

/** One account's recent prompts of a kind, and whether new ones are kept. */
const promptHistoryQuery = (kind: PromptKind) =>
  queryOptions({
    queryKey: ["prompt-history", kind],
    queryFn: () => api<HistoryData>(`/api/prompts?kind=${kind}`),
  });
const promptKey = (text: string) => text.replace(/\s+/g, " ").trim().toLocaleLowerCase();

/** The edit applied locally, as the server applies it, so likes and forgets show at once. */
function editHistory(data: HistoryData, edit: HistoryEdit): HistoryData {
  if (edit.action === "clear")
    return { ...data, prompts: data.prompts.filter((entry) => entry.liked) };
  const key = promptKey(edit.text);
  const found = data.prompts.some((entry) => promptKey(entry.text) === key);
  if (edit.action === "forget")
    return { ...data, prompts: data.prompts.filter((entry) => promptKey(entry.text) !== key) };
  if (!found)
    return edit.liked
      ? {
          ...data,
          prompts: [
            { text: edit.text.trim(), at: new Date().toISOString(), uses: 0, liked: true },
            ...data.prompts,
          ],
        }
      : data;
  return {
    ...data,
    prompts: data.prompts.map((entry) =>
      promptKey(entry.text) === key ? { ...entry, liked: edit.liked || undefined } : entry,
    ),
  };
}

/**
 * Applies a change to the cached histories at once and rolls it back if the server refuses.
 * Changes run in order; only the last one to settle writes the server's copy back.
 */
function optimistic<T>(
  client: QueryClient,
  kinds: PromptKind[],
  change: (data: HistoryData, input: T) => HistoryData,
) {
  const keys = kinds.map((kind) => promptHistoryQuery(kind).queryKey);
  return {
    mutationKey: ["prompt-history"],
    scope: { id: "prompt-history" },
    // Synchronous, so a switch moves in the same frame as the tap.
    onMutate: (input: T) => {
      const previous = keys.map((queryKey) => client.getQueryData<HistoryData>(queryKey));
      keys.forEach((queryKey) => {
        void client.cancelQueries({ queryKey }, { revert: false });
        client.setQueryData<HistoryData>(queryKey, (data) => data && change(data, input));
      });
      return previous;
    },
    onError: (_error: unknown, _input: T, previous?: (HistoryData | undefined)[]) =>
      keys.forEach((queryKey, index) => client.setQueryData(queryKey, previous?.[index])),
    onSettled: () => {
      if (client.isMutating({ mutationKey: ["prompt-history"] }) <= 1)
        void client.invalidateQueries({ queryKey: ["prompt-history"] });
    },
  };
}

/** Keep Recent Prompts, shared by the composer's history and Settings. Off forgets unliked prompts. */
export function useKeepRecentPrompts(enabled = true) {
  const client = useQueryClient();
  const history = useQuery({ ...promptHistoryQuery("positive"), enabled });
  const change = useMutation({
    mutationFn: (on: boolean) => post("/api/prompts/enabled", { enabled: on }),
    ...optimistic<boolean>(client, ["positive", "negative"], (data, on) => ({
      enabled: on,
      prompts: on ? data.prompts : data.prompts.filter((entry) => entry.liked),
    })),
  });
  return { history, change };
}

/**
 * A prompt box's Recent Prompts: its tool, and the popup the tool opens, which the box anchors
 * where the tool stands (`TextBox` `popups`).
 */
export function usePromptHistory({
  kind,
  value,
  onPick,
  button = false,
}: {
  kind: PromptKind;
  value: string;
  onPick: (text: string) => void;
  button?: boolean;
}): { action: Action; popup: ReactNode } {
  const [opened, setOpened] = useState(false),
    [query, setQuery] = useState("");
  const combobox = useCombobox({ opened });
  const client = useQueryClient();
  const history = useQuery({ ...promptHistoryQuery(kind), enabled: opened });
  const keep = useKeepRecentPrompts(opened);
  const edit = useMutation({
    mutationFn: (input: HistoryEdit) =>
      // Like's route keeps its earlier name.
      post<HistoryData>(`/api/prompts/${input.action === "like" ? "pin" : input.action}`, {
        ...input,
        action: undefined,
        kind,
        ...(input.action === "clear" ? { keepLiked: true } : {}),
      }),
    ...optimistic<HistoryEdit>(client, [kind], editHistory),
  });
  const { mutate } = edit;
  const like = useCallback(
    (text: string, liked: boolean) => mutate({ action: "like", text, liked }),
    [mutate],
  );
  const forget = useCallback((text: string) => mutate({ action: "forget", text }), [mutate]);
  const prompts = history.data?.prompts;
  const clearDisabled = useMemo(() => !prompts?.some((entry) => !entry.liked), [prompts]);
  const key = opened ? promptKey(value) : "";
  const currentLiked =
    Boolean(key) && prompts?.some((entry) => entry.liked && promptKey(entry.text) === key);
  // The box it opens from already says which prompt.
  const title = "Recent";
  const action: Action = {
    id: "history",
    label: title,
    icon: icons.history,
    onClick: () => setOpened(true),
  };
  const popup = (
    <ChipPopup
      title={title}
      position="top-end"
      opened={opened}
      onOpenedChange={setOpened}
      target={
        button ? (
          <ActionIcon
            type="button"
            variant="subtle"
            color="gray"
            aria-label={title}
            onClick={() => setOpened(!opened)}
          >
            <icons.history size={18} />
          </ActionIcon>
        ) : (
          <span />
        )
      }
      tooltip={button}
      onClear={() => mutate({ action: "clear" })}
      clearDisabled={clearDisabled}
      actions={
        <Switch
          // Remounts once loaded so the saved state appears without the thumb sliding.
          key={keep.history.data ? "loaded" : "loading"}
          size="sm"
          label="Keep"
          aria-label="Keep Recent Prompts"
          checked={keep.history.data?.enabled ?? false}
          disabled={!keep.history.data}
          onChange={(event) => keep.change.mutate(event.currentTarget.checked)}
        />
      }
      leading={
        <Button
          variant="default"
          disabled={!value.trim() || currentLiked}
          onClick={() => like(value, true)}
        >
          Like Current
        </Button>
      }
    >
      <Combobox
        store={combobox}
        onOptionSubmit={(text) => {
          onPick(text);
          setOpened(false);
        }}
      >
        <Stack
          flex={1}
          gap="sm"
          mih={0}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              if (value.trim() && !currentLiked) like(value, true);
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
          {history.isPending ? (
            <LoadingState label="Loading Prompt History" fill />
          ) : history.error ? (
            <Alert color="red">{history.error.message}</Alert>
          ) : (
            <PromptHistoryOptions
              prompts={prompts}
              query={query}
              opened={opened}
              selectFirstOption={combobox.selectFirstOption}
              onLike={like}
              onForget={forget}
            />
          )}
        </Stack>
      </Combobox>
    </ChipPopup>
  );
  return { action, popup };
}

const PromptHistoryOptions = memo(function PromptHistoryOptions({
  prompts,
  query,
  opened,
  selectFirstOption,
  onLike,
  onForget,
}: {
  prompts?: PromptEntry[];
  query: string;
  opened: boolean;
  selectFirstOption: () => unknown;
  onLike: (text: string, liked: boolean) => void;
  onForget: (text: string) => void;
}) {
  const search = query.trim().toLocaleLowerCase();
  const { visible, optionsKey } = useMemo(() => {
    const filtered = (prompts ?? [])
      .filter((entry) => entry.text.toLocaleLowerCase().includes(search))
      .sort(
        (a, b) =>
          Number(Boolean(b.liked)) - Number(Boolean(a.liked)) ||
          Date.parse(b.at) - Date.parse(a.at),
      );
    const visible = search
      ? filtered.slice(0, 60)
      : [
          ...filtered.filter((entry) => entry.liked),
          ...filtered.filter((entry) => !entry.liked).slice(0, 60),
        ];
    return { visible, optionsKey: visible.map((entry) => entry.text).join("\n") };
  }, [prompts, search]);
  useEffect(() => {
    if (opened) selectFirstOption();
  }, [opened, optionsKey, selectFirstOption]);
  return (
    <ScrollArea.Autosize mah="min(45dvh, 400px)">
      <Combobox.Options aria-label="Recent">
        {visible.map((entry) => (
          <Group key={entry.text} gap={4} wrap="nowrap">
            <Combobox.Option
              value={entry.text}
              py="xs"
              px="xs"
              flex={1}
              miw={0}
              aria-label={`Use Prompt: ${entry.text}`}
            >
              <Text size="sm" lineClamp={3}>
                {entry.text}
              </Text>
              <Text size="xs" c="dimmed">
                {entry.liked ? "Liked · " : ""}
                {plural(entry.uses, "Use")}
              </Text>
            </Combobox.Option>
            <Tooltip label="Like Prompt">
              <ActionIcon
                aria-label="Like Prompt"
                aria-pressed={Boolean(entry.liked)}
                variant={entry.liked ? "light" : "subtle"}
                color={entry.liked ? undefined : "gray"}
                onClick={() => onLike(entry.text, !entry.liked)}
              >
                <icons.like size={16} fill={entry.liked ? "currentColor" : "none"} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label="Forget Prompt">
              <ActionIcon
                aria-label="Forget Prompt"
                color="gray"
                variant="subtle"
                onClick={() => onForget(entry.text)}
              >
                <icons.delete size={16} />
              </ActionIcon>
            </Tooltip>
          </Group>
        ))}
        {!visible.length && (
          <EmptyState fill>{search ? "No matches." : "No saved prompts."}</EmptyState>
        )}
      </Combobox.Options>
    </ScrollArea.Autosize>
  );
});
