// What can be done with a message already sent, and with the reply to it.
import { useMutation } from "@tanstack/solid-query";

import { api, StudioError } from "../../../api/client";
import type { ChatConversation, ChatMessage } from "../../../api/types.gen";
import { optimistic, queryClient } from "../../../queries/client/client";
import { chatKeys, type Thread } from "./cache";
import { changeThread } from "./queries";
import { asSent, timeZone } from "./send";
import {
  atVersion,
  deletedWith,
  keepRow,
  markSending,
  putBack,
  replying,
  sent,
  unless,
} from "./sending";

/** Stops the running reply, whose thread reads as stopped at once. */
export const useStop = () => {
  const stop = useMutation(() => ({
    mutationFn: async (id: string) => {
      // The reply to a message still being sent has yet to start.
      await sent(id);
      return api.request("POST /api/plugins/chat/conversations/{id}/stop", { params: { id } });
    },
  }));
  return {
    mutate: optimistic(stop, (id) => {
      let was: ChatConversation | undefined;
      changeThread(id, (thread) => {
        if (thread.conversation.status !== "running") return thread;
        was = thread.conversation;
        return { ...thread, conversation: { ...was, status: "idle", waiting: undefined } };
      });
      return (error?: unknown) => {
        // Refused because the reply had already ended, it is as stopped as it can be.
        if (!was || (error instanceof StudioError && error.status === 409)) return;
        const running = was;
        changeThread(id, (thread) => ({
          ...thread,
          conversation: unless(thread.conversation, running, "idle"),
        }));
      };
    }),
  };
};
export const useRegenerate = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; model?: string; messageId?: number; continue?: boolean }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/regenerate", {
        params: { id: v.id },
        body: { model: v.model, messageId: v.messageId, continue: v.continue },
      }),
  }));
/** Shows another version of a message; its stepper moves at once and the thread follows it. */
export const useShowVersion = () => {
  const show = useMutation(() => ({
    mutationFn: (v: { id: string; messageId: number }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/messages/{messageId}/version", {
        params: { id: v.id, messageId: String(v.messageId) },
      }),
  }));
  return {
    get isPending() {
      return show.isPending;
    },
    mutate: optimistic(show, ({ id, messageId }) => {
      const cached = queryClient.getQueryData<Thread>(chatKeys.conversation(id));
      const stepped = cached?.messages?.find((m) => m.versions?.ids?.includes(messageId));
      const from = stepped?.versions?.ids?.[stepped.versions.index - 1];
      const step = (to: number) =>
        changeThread(id, (thread) => ({
          ...thread,
          messages: atVersion(thread.messages ?? [], to),
        }));
      if (!from) return undefined;
      step(messageId);
      return () => step(from);
    }),
  };
};
/** Sends a waiting message into the reply at its next step, or straight away when none is running. */
export const useSteer = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; messageId: number }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/messages/{messageId}/steer", {
        params: { id: v.id, messageId: String(v.messageId) },
      }),
  }));
/** Deletes a message with its reply, or a reply alone, which leave the thread at once. */
export const useDeleteMessage = () => {
  const remove = useMutation(() => ({
    mutationFn: (v: { id: string; messageId: number }) =>
      api.request("DELETE /api/plugins/chat/conversations/{id}/messages/{messageId}", {
        params: { id: v.id, messageId: String(v.messageId) },
      }),
  }));
  return {
    get isPending() {
      return remove.isPending;
    },
    mutate: optimistic(remove, ({ id, messageId }) => {
      let gone: ChatMessage[] = [];
      changeThread(id, (thread) => {
        gone = deletedWith(thread.messages ?? [], messageId);
        return { ...thread, messages: thread.messages?.filter((m) => !gone.includes(m)) ?? null };
      });
      return () =>
        changeThread(id, (thread) => ({
          ...thread,
          messages: putBack(thread.messages ?? [], gone),
        }));
    }),
  };
};
/** Answers a message again with other words, which take its place in the thread at once. */
export const useEditMessage = () => {
  const edit = useMutation(() => ({
    mutationFn: (v: { id: string; message: ChatMessage; content: string; model?: string }) =>
      api.request("PUT /api/plugins/chat/conversations/{id}/messages/{messageId}", {
        params: { id: v.id, messageId: String(v.message.id) },
        body: {
          content: v.content,
          images: v.message.images,
          files: v.message.files?.map((f) => f.id),
          model: v.model,
          timeZone: timeZone(),
        },
      }),
  }));
  let end = () => {};
  // Its message is being sent until Studio answers, whichever way.
  const settling = <V>(mutation: { mutate: (v: V) => Promise<unknown> }) => ({
    mutate: (v: V) => mutation.mutate(v).finally(end),
  });
  return {
    get error() {
      return edit.error;
    },
    get isPending() {
      return edit.isPending;
    },
    reset: () => edit.reset(),
    mutate: optimistic(settling(edit), ({ content, id, message }) => {
      const { files, images } = message;
      const shown = asSent({ content, files, images });
      const of = message.versions?.ids ?? [message.id];
      shown.versions = { count: of.length + 1, ids: [...of, shown.id], index: of.length + 1 };
      // The message's own row takes the new words, so a refused edit opens again with them.
      keepRow(shown.id, message.id);
      end = markSending(id, shown.id);
      let was: ChatConversation | undefined;
      let gone: ChatMessage[] = [];
      changeThread(id, (thread) => {
        const messages = thread.messages ?? [];
        const at = messages.findIndex((m) => m.id === message.id);
        if (at < 0) return thread;
        was = thread.conversation;
        gone = messages.slice(at).filter((m) => !m.queue);
        const kept = messages.filter((m) => !gone.includes(m));
        const queued = kept.findIndex((m) => m.queue);
        return {
          ...thread,
          conversation: replying(was),
          messages: kept.toSpliced(queued < 0 ? kept.length : queued, 0, shown),
        };
      });
      return () => {
        const before = was;
        if (!before) return;
        changeThread(id, (thread) => ({
          ...thread,
          conversation: unless(thread.conversation, before, "running"),
          messages: putBack(thread.messages?.filter((m) => m.id !== shown.id) ?? [], gone),
        }));
      };
    }),
  };
};
