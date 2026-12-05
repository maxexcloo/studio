// Chat: one conversation with a Radiance chat model. The reply streams in while it runs.
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";

import {
  useChatModels,
  useCreateConversation,
  useDraft,
  useRenameConversation,
  useSendMessage,
  useThread,
} from "@/data/chat";
import { colours, columnWidth } from "@/theme";
import { Bubble } from "@/ui/Bubble";
import { Caption } from "@/ui/Caption";
import { ColumnHeader } from "@/ui/ColumnHeader";
import { Empty } from "@/ui/Empty";
import { notify } from "@/ui/feedback";
import { useInsets } from "@/ui/insets";
import { Loading } from "@/ui/Loading";
import { PromptBar } from "@/ui/PromptBar";

type Turn = { from: "assistant" | "user"; id: string; text: string };

export default function Chat() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const thread = useThread(id);
  const models = useChatModels();
  const [chosen, setChosen] = useState<string>();
  const draft = useDraft(id);
  const create = useCreateConversation();
  const send = useSendMessage();
  const rename = useRenameConversation();
  const insets = useInsets();
  const list = useRef<FlatList<Turn>>(null);
  const [text, setText] = useState("");

  const conversation = thread.data?.conversation;
  const model = conversation?.model ?? chosen ?? models.ids[0];
  const turns: Turn[] = (thread.data?.messages ?? []).flatMap((message) =>
    (message.role === "user" || message.role === "assistant") && message.content
      ? [{ from: message.role, id: String(message.id), text: message.content }]
      : [],
  );
  if (draft) turns.push({ from: "assistant", id: "draft", text: draft });
  const running = conversation?.status === "running";

  useEffect(() => {
    list.current?.scrollToEnd({ animated: true });
  }, [turns.length, draft]);

  const submit = async (content: string) => {
    if (!model) return;
    setText("");
    try {
      const target =
        conversation?.id ?? (await create.mutateAsync({ model, title: content.slice(0, 80) })).id;
      if (target !== id) router.setParams({ id: target });
      await send.mutateAsync({ content, id: target });
    } catch (error) {
      setText(content);
      notify(error instanceof Error ? error.message : "Could not send", "warning");
    }
  };

  const empty = models.isError ? (
    <Empty
      action={{ key: "retry", onPress: () => void models.refetch(), title: "Retry" }}
      failed
      title="Chat models are unavailable."
    />
  ) : models.isSuccess && models.ids.length === 0 ? (
    <Empty icon="chat" title="Radiance serves no chat models." />
  ) : thread.isError ? (
    <Empty
      action={{ key: "retry", onPress: () => void thread.refetch(), title: "Retry" }}
      failed
      title="This chat could not load."
    />
  ) : (
    <Empty icon="chat" title="Plan a series, refine a prompt or ask about models." />
  );

  return (
    <View style={styles.screen}>
      <ColumnHeader
        actions={[
          ...(conversation
            ? [
                {
                  icon: "edit" as const,
                  key: "rename",
                  onPress: () => void rename(conversation),
                  title: "Rename",
                },
              ]
            : []),
          {
            icon: "new",
            key: "new",
            onPress: () => router.setParams({ id: "" }),
            title: "New Chat",
          },
        ]}
        menu={
          models.ids.length > 1 && !conversation
            ? {
                actions: models.ids.map((each) => ({
                  key: each,
                  onPress: () => setChosen(each),
                  selected: each === model,
                  title: each,
                })),
                icon: "options",
                label: "Model",
              }
            : undefined
        }
        space="chat"
        title={conversation?.title ?? "New Chat"}
      />
      <FlatList
        ref={list}
        contentContainerStyle={[styles.list, { paddingBottom: 120 + insets.bottom }]}
        contentInset={{ top: insets.top }}
        contentOffset={{ x: 0, y: -insets.top }}
        data={turns}
        keyboardDismissMode="interactive"
        keyExtractor={(turn) => turn.id}
        ListEmptyComponent={id && thread.isPending ? <Loading /> : empty}
        ListFooterComponent={
          conversation?.error ? <Caption text={conversation.error} /> : undefined
        }
        renderItem={({ item }) => <Bubble from={item.from} text={item.text} />}
        scrollIndicatorInsets={{ top: insets.top }}
      />
      <PromptBar
        onChange={setText}
        onSubmit={(content) => {
          if (!running && content.trim()) void submit(content.trim());
        }}
        placeholder="Message"
        value={text}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    alignSelf: "center",
    flexGrow: 1,
    gap: 20,
    maxWidth: columnWidth,
    paddingHorizontal: 16,
    paddingTop: 8,
    width: "100%",
  },
  screen: { backgroundColor: colours.background, flex: 1 },
});
