import { Button, Group, Title } from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { StudioError } from "studio-web";
import { type Thread, chatKeys } from "studio-web/chat";
import type { StoreMedia } from "studio-web/types";

import { EmptyState } from "../../ui/EmptyState";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { usePhone } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import { MediaViewer } from "../gallery/lazyMedia";
import { useWork } from "../generation/composer/profile";
import { useAttachments, useReadsImages } from "./attachments";
import { useChatActions } from "./ChatActions";
import { ChatComposer } from "./ChatComposer";
import { ChatMessages } from "./ChatMessages";
import type { OpenMedia } from "./ChatTool";
import {
  running,
  titleFrom,
  useChatModels,
  useCreateConversation,
  useSendMessage,
  useThread,
  useUpdateConversation,
} from "./data";
import type { ChatDraftState } from "./links";
import { useStopReply } from "./turns";

import layout from "../../theme/layout.module.css";
import surfaces from "../../theme/surfaces.module.css";
import classes from "./Chat.module.css";

const atEnd = () =>
  window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 96;
const toEnd = () => window.scrollTo({ top: document.documentElement.scrollHeight });

/** One conversation, or a new chat without `id`: its header, messages and composer. */
export function ChatThread({ id }: { id?: string }) {
  const phone = usePhone();
  const navigate = useNavigate();
  const client = useQueryClient();
  const thread = useThread(id);
  const models = useChatModels();
  const create = useCreateConversation();
  const send = useSendMessage();
  const update = useUpdateConversation();
  const stop = useStopReply();
  const actions = useChatActions();
  const conversation = thread.data?.conversation;
  const messages = thread.data?.messages ?? [];
  // Each conversation keeps its unsent text, as does a new chat.
  const [drafts, setDrafts] = useRemembered<Record<string, string>>("chat-drafts", {});
  const draftKey = id ?? "new";
  const setDraft = useCallback(
    (key: string, text: string) =>
      setDrafts(({ [key]: _, ...rest }) => (text ? { ...rest, [key]: text } : rest)),
    [setDrafts],
  );
  // Text files land at the end of the draft they were attached to.
  const attachments = useAttachments((text) =>
    setDrafts(({ [draftKey]: before, ...rest }) => ({
      ...rest,
      [draftKey]: before ? `${before}\n\n${text}` : text,
    })),
  );
  // Text handed over by navigation (Chat About This) becomes the draft once, here where it's kept.
  const location = useLocation();
  const handed = (location.state as ChatDraftState | null)?.draft;
  useEffect(() => {
    if (!handed) return;
    setDraft(draftKey, handed);
    void navigate(location.pathname, { replace: true, state: null });
  }, [draftKey, handed, location.pathname, navigate, setDraft]);
  const [chosen, setChosen] = useRemembered<string | null>("chat-model", null);
  const available = models.data ?? [];
  const textModel = useWork()?.textModel;
  // A new chat takes the model last chatted on, else Studio's text model, else the first listed.
  const listed = (id?: string | null) => available.find((each) => each.id === id)?.id;
  const fallback = listed(chosen) ?? listed(textModel) ?? available[0]?.id;
  // A conversation whose model is gone answers on the same fallback.
  const model =
    conversation && (!models.isSuccess || available.some(({ id }) => id === conversation.model))
      ? conversation.model
      : fallback;
  const readsImages = useReadsImages(model);
  const [viewing, setViewing] = useState<{ id: number; items: StoreMedia[] }>();
  const open = useCallback<OpenMedia>((item, items) => setViewing({ id: item.id, items }), []);
  // New text keeps the end in view while it was in view; opening a conversation starts there.
  const following = useRef(true);
  useEffect(() => {
    const scroll = () => (following.current = atEnd());
    window.addEventListener("scroll", scroll, { passive: true });
    return () => window.removeEventListener("scroll", scroll);
  }, []);
  const loaded = Boolean(thread.data);
  useLayoutEffect(() => {
    following.current = true;
    toEnd();
  }, [id, loaded]);
  const follow = useCallback(() => {
    if (following.current) toEnd();
  }, []);
  useLayoutEffect(follow, [follow, messages.length, conversation?.status]);

  if (thread.error instanceof StudioError && thread.error.status === 404)
    return <Navigate to="/chat" replace />;

  const submit = async (content: string) => {
    if (!model) return;
    if (model !== chosen) setChosen(model);
    const images = attachments.ids;
    setDraft(draftKey, "");
    attachments.set([]);
    following.current = true;
    let target = id;
    try {
      if (!target) {
        const created = await create.mutateAsync({ model, title: titleFrom(content) });
        target = created.id;
        client.setQueryData<Thread>(chatKeys.conversation(target), {
          conversation: created,
          messages: [],
          nextAfter: 0,
        });
        void navigate(`/chat/${target}`, { replace: phone });
      }
      await send.mutateAsync({ content, id: target, images, model });
    } catch {
      // The failure notice comes from the mutation; the message returns to its box.
      setDraft(target ?? draftKey, content);
      attachments.set(images);
    }
  };

  const viewed = viewing?.items.find((item) => item.id === viewing.id);
  const empty = models.isError ? (
    <LoadFailed error={models.error}>Chat models are unavailable.</LoadFailed>
  ) : models.isSuccess && available.length === 0 ? (
    <EmptyState>No chat models are available.</EmptyState>
  ) : (
    <EmptyState>Plan a series, refine a prompt or ask about your gallery.</EmptyState>
  );
  return (
    <div className={classes.thread}>
      <Group
        gap="xs"
        wrap="nowrap"
        className={`${classes.threadHeader} ${layout.stickyBar} ${surfaces.chromeGlass}`}
      >
        {phone && (
          <Button
            component={Link}
            to="/chat"
            variant="subtle"
            color="gray"
            px={8}
            leftSection={<ArrowLeft size={18} />}
          >
            Chats
          </Button>
        )}
        <Title order={2} size="h4" flex={1} miw={0} lineClamp={1}>
          {conversation?.title ?? (id ? "" : "New Chat")}
        </Title>
        {conversation && actions.menu(conversation)}
      </Group>
      <div className={classes.messages}>
        {id && thread.isPending ? (
          <LoadingState label="Loading Chat" view />
        ) : thread.isError ? (
          <LoadFailed error={thread.error}>This chat couldn't load.</LoadFailed>
        ) : messages.length === 0 && !running(conversation) ? (
          empty
        ) : (
          <ChatMessages
            conversation={conversation}
            model={model}
            messages={messages}
            onStream={follow}
            open={open}
          />
        )}
      </div>
      <ChatComposer
        draft={drafts[draftKey] ?? ""}
        onDraft={(text) => setDraft(draftKey, text)}
        model={model}
        models={available}
        onModel={(next) =>
          conversation ? update.mutate({ ...conversation, model: next }) : setChosen(next)
        }
        modelLocked={running(conversation) || update.isPending}
        blocked={
          running(conversation) || create.isPending || send.isPending || (!!id && !conversation)
        }
        focusKey={draftKey}
        onSend={(content) => void submit(content)}
        attachments={attachments}
        readsImages={readsImages}
        onStop={
          conversation && running(conversation) && !stop.isPending
            ? () => stop.mutate(conversation.id)
            : undefined
        }
      />
      {actions.dialogs}
      {viewed && viewing && (
        <MediaViewer
          item={viewed}
          items={viewing.items}
          navigate={(item) => setViewing({ ...viewing, id: item.id })}
          close={() => setViewing(undefined)}
        />
      )}
    </div>
  );
}
