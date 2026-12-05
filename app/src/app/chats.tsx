// Chats: every conversation, newest first, with its last change.
import { router } from "expo-router";
import { useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";

import { useRenameChat } from "@/components/renameChat";
import { ago, useConversations, useDeleteConversation } from "@/data/chat";
import { colours, columnWidth } from "@/theme";
import { Empty } from "@/ui/Empty";
import { confirm, tap } from "@/ui/feedback";
import { Header } from "@/ui/Header";
import { useInsets } from "@/ui/insets";
import { ListRow } from "@/ui/ListRow";
import { Loading } from "@/ui/Loading";

export default function Chats() {
  const [query, setQuery] = useState("");
  const insets = useInsets();
  const conversations = useConversations();
  const remove = useDeleteConversation();
  const rename = useRenameChat();
  const text = query.trim().toLowerCase();
  const shown = conversations.items.filter((each) => each.title.toLowerCase().includes(text));

  return (
    <View style={styles.screen}>
      <Header
        action={{
          icon: "new",
          key: "new",
          onPress: () => router.navigate({ params: { id: "" }, pathname: "/chat" }),
          title: "New Chat",
        }}
        large
        search={{ onChange: setQuery, placeholder: "Search Chats", value: query }}
        title="Chats"
      />
      <FlatList
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
        contentInsetAdjustmentBehavior="automatic"
        data={shown}
        keyboardDismissMode="on-drag"
        keyExtractor={(chat) => chat.id}
        ListEmptyComponent={
          conversations.isPending ? (
            <Loading />
          ) : conversations.isError ? (
            <Empty
              action={{ key: "retry", onPress: () => void conversations.refetch(), title: "Retry" }}
              failed
              title="Chats could not load."
            />
          ) : (
            <Empty icon="chats" title={query ? "No chats match." : "No chats."} />
          )
        }
        onEndReached={() =>
          conversations.hasNextPage &&
          !conversations.isFetchingNextPage &&
          void conversations.fetchNextPage()
        }
        renderItem={({ item: chat }) => (
          <ListRow
            actions={[
              {
                icon: "edit",
                key: "rename",
                onPress: () => void rename(chat),
                title: "Rename",
              },
              {
                destructive: true,
                icon: "trash",
                key: "delete",
                onPress: async () => {
                  const ok = await confirm({
                    confirm: "Delete",
                    message: chat.title,
                    title: "Delete Chat",
                  });
                  if (!ok) return;
                  tap();
                  remove.mutate(chat.id, {});
                },
                title: "Delete",
              },
            ]}
            detail={ago(chat.updatedAt)}
            href={{ params: { id: chat.id }, pathname: "/chat" }}
            subtitle={chat.status === "running" ? "Replying…" : chat.model}
            title={chat.title}
          />
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  list: { alignSelf: "center", flexGrow: 1, maxWidth: columnWidth, width: "100%" },
  screen: { backgroundColor: colours.background, flex: 1 },
});
