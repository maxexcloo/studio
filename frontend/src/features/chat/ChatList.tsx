import { Button, Group, Stack, Text, UnstyledButton } from "@mantine/core";
import { useState } from "react";
import { Link } from "react-router";

import { formatShortDate, formatTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { SearchInput } from "../../ui/SearchInput";
import { usePhone } from "../../ui/usePhone";
import { MorePages } from "../gallery/MorePages";
import { useChatActions } from "./ChatActions";
import { type Conversation, running, useChatModelName, useConversations } from "./data";

import classes from "./Chat.module.css";

const when = (time: number) =>
  new Date(time).toDateString() === new Date().toDateString()
    ? formatTime(time)
    : formatShortDate(time);

/** Every conversation, newest change first, with New Chat and search over those loaded. */
export function ChatList({ current }: { current?: string }) {
  const phone = usePhone();
  const { list, items } = useConversations();
  const actions = useChatActions();
  const modelName = useChatModelName();
  const [query, setQuery] = useState("");
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const text = query.trim().toLowerCase();
  const shown = text ? items.filter((each) => each.title.toLowerCase().includes(text)) : items;
  const row = (conversation: Conversation) => (
    <Group
      key={conversation.id}
      gap={0}
      wrap="nowrap"
      className={classes.row}
      data-current={conversation.id === current || undefined}
    >
      <UnstyledButton
        component={Link}
        to={`/chat/${conversation.id}`}
        aria-current={conversation.id === current ? "page" : undefined}
        className={classes.rowLink}
      >
        <Text size="sm" fw={500} truncate>
          {conversation.title}
        </Text>
        <Group gap="xs" wrap="nowrap" justify="space-between">
          <Text size="xs" c="dimmed" truncate>
            {running(conversation) ? "Replying…" : modelName(conversation.model)}
          </Text>
          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
            {when(conversation.updatedAt)}
          </Text>
        </Group>
      </UnstyledButton>
      {actions.menu(conversation)}
    </Group>
  );
  return (
    <Stack gap="sm" ref={setRoot} className={classes.list} component="nav" aria-label="Chats">
      <Group gap="xs" wrap="nowrap" className={classes.listToolbar}>
        <SearchInput
          aria-label="Search Chats"
          placeholder="Search Chats"
          flex={1}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onClear={() => setQuery("")}
        />
        <Button
          component={Link}
          to={phone ? "/chat/new" : "/chat"}
          variant={phone ? "filled" : "default"}
          radius="xl"
          size="sm"
          leftSection={<icons.add size={16} />}
        >
          New Chat
        </Button>
      </Group>
      {list.isPending ? (
        <LoadingState label="Loading Chats" fill={!phone} view={phone} />
      ) : list.isError ? (
        <LoadFailed error={list.error}>Chats couldn't load.</LoadFailed>
      ) : shown.length === 0 ? (
        <EmptyState fill={!phone}>{text ? "No matches." : "No chats."}</EmptyState>
      ) : (
        <Stack gap={2}>
          {shown.map(row)}
          <MorePages listing={list} results={text} root={phone ? null : root} />
        </Stack>
      )}
      {actions.dialogs}
    </Stack>
  );
}
