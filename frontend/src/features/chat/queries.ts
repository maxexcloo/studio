import { type InfiniteData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import { createStore, flush } from "solid-js";

import { api, StudioError } from "../../api/client";
import type {
  ChatConversation,
  ChatFile,
  ChatMessage,
  ChatRead,
  JSONValue,
  StoreChatPreset,
  StudioRequest,
} from "../../api/types.gen";
// Chat on the data layer's keys and queries; its sync keeps conversations, threads and the streaming
// drafts current. What is added here is how long each reply thought and the reasoning kept above it.
import { onAccountReset } from "../../lib/saved/account-reset";
import { onEvent } from "../../queries/account/events";
import { patchCached } from "../../queries/account/settings";
import { optimistic, queryClient, shared } from "../../queries/client/client";
import { useObserved } from "../../queries/client/observed";
import {
  chatKeys,
  type ChatView,
  chatQueries,
  type ConversationPage,
  type Drafts,
  type Reads,
  type Thread,
} from "./cache";
import {
  atVersion,
  deletedWith,
  inTurn,
  keepRow,
  markSending,
  nextSending,
  putBack,
  replying,
  sent,
  unless,
} from "./sending";

export type { Thread };

export const useChats = (view: () => ChatView = () => ({})) =>
  useInfiniteQuery(() => chatQueries.conversations(view()));
export const chatItems = (pages: InfiniteData<ConversationPage, unknown>) =>
  pages.pages.flatMap((p) => p.items ?? []);

/** The conversation with its newest messages, and earlier ones once read; a new one has none to read. */
export const useChat = (id: () => string) =>
  useQuery(() => {
    const options = chatQueries.conversation(id());
    return { ...options, enabled: id() !== "new" };
  });
/** The IDs of the items a chat has made. */
export const chatResults = (id: string) => ({
  queryKey: chatKeys.results(id),
  // Oldest first, the order the viewer steps through them.
  queryFn: async () => {
    const r = await api.request("GET /api/media", {
      query: { origin: "chat", "origin-ref": id, ids: "true" },
    });
    return { ...r, ids: r.ids?.toSorted((a, b) => a - b) };
  },
});
/** How many items a chat has made, for its Show in Gallery. */
export const useChatResults = (id: () => string) =>
  useQuery(() => ({
    ...chatResults(id()),
    enabled: id() !== "new",
    select: (r) => r.ids?.length ?? 0,
  }));
/** The tools chat offers, by name, with their titles. */
export const useChatTools = shared(() =>
  useQuery(
    () => chatQueries.tools(),
    () => queryClient,
  ),
);
/** How far each chat was read on any of the account's devices. */
export const useReads = shared(() =>
  useQuery(
    () => chatQueries.reads(),
    () => queryClient,
  ),
);
/**
 * Saves how far a chat was read, which every list shows at once. A plain change to the cache rather
 * than `useMutation`: it is saved from an effect as a chat is left, where the transaction Solid Query
 * opens would hold everything that leaving wrote, text just typed included, until Studio answers.
 */
export const saveRead = (id: string, read: ChatRead) => {
  const { rollBack } = patchCached<Reads>(chatKeys.reads, (reads) => ({ ...reads, [id]: read }));
  const save = queryClient.getMutationCache().build(queryClient, {
    mutationFn: async () => {
      // A chat just started has somewhere to keep it once Studio has made it.
      await sent(id);
      try {
        await api.request("PUT /api/plugins/chat/conversations/{id}/read", {
          params: { id },
          body: read,
        });
      } catch (error) {
        // A deleted chat has nothing left to mark.
        if (!(error instanceof StudioError && error.status === 404)) throw error;
      }
    },
  });
  // The shared notice reports a failure.
  void save.execute(undefined).catch(rollBack);
};
/** The presets administrators offer to everyone, of those the account may use. */
export const useSharedPresets = () =>
  useQuery(() => ({ ...chatQueries.presets(), select: (list) => list ?? [] }));
/** Offers a preset to everyone, in place of the one saved under `saved` or its own name. */
export const useSaveSharedPreset = () =>
  useMutation(() => ({
    mutationFn: (v: { preset: StoreChatPreset; saved?: string }) =>
      api.request("PUT /api/plugins/chat/presets", { query: { name: v.saved }, body: v.preset }),
    onSuccess: (list) => queryClient.setQueryData(chatKeys.presets, list),
  }));
export const useDeleteSharedPreset = () =>
  useMutation(() => ({
    mutationFn: (name: string) =>
      api.request("DELETE /api/plugins/chat/presets", { query: { name } }),
    onSuccess: (list) => queryClient.setQueryData(chatKeys.presets, list),
  }));
/** Text and reasoning streaming in for one conversation alone, so other chats' deltas never wake it. */
export const useDraft = (id: () => string) =>
  useObserved(() => ({ ...chatQueries.drafts(), select: (drafts) => drafts[id()] }));

/** How long each running reply has thought, and the reasoning kept above each finished one. */
const [timing, setTiming] = createStore<
  Record<string, { turn: string; started: number; secs?: number }>
>({});
export const [thoughts, setThoughts] = createStore<Record<number, { secs: number; text: string }>>(
  {},
);
export const thoughtSecs = (id: string) => timing[id]?.secs;
onAccountReset(() => {
  for (const set of [setTiming, setThoughts] as const)
    set((all: Record<string, unknown>) => {
      for (const id of Object.keys(all)) delete all[id];
    });
});

// These run before the data layer's handlers, which clear the draft a saved reply replaces.
onEvent("chat.thinking", ({ conversationId, turn }) =>
  setTiming((t) => {
    if (t[conversationId]?.turn !== turn) t[conversationId] = { turn, started: Date.now() };
  }),
);
onEvent("chat.delta", ({ conversationId }) =>
  setTiming((t) => {
    const r = t[conversationId];
    if (r && r.secs === undefined)
      r.secs = Math.max(1, Math.round((Date.now() - r.started) / 1000));
  }),
);
onEvent("chat.draft.dropped", ({ conversationId }) =>
  setTiming((t) => {
    delete t[conversationId];
  }),
);
onEvent("chat.message", ({ conversationId, message }) => {
  const thinking = queryClient.getQueryData<Drafts>(chatKeys.drafts)?.[conversationId]?.thinking;
  setTiming((t) => {
    if (message.role === "assistant" && thinking) {
      const r = t[conversationId];
      const secs = r?.secs ?? (r ? Math.max(1, Math.round((Date.now() - r.started) / 1000)) : 1);
      setThoughts((all) => {
        all[message.id] = { secs, text: thinking };
      });
    }
    delete t[conversationId];
  });
});
onEvent("chat.turn", ({ conversationId, status }) => {
  if (status !== "running")
    setTiming((t) => {
      delete t[conversationId];
    });
});

/** Changes an open thread at once; a flush shows it before a request starts. */
const changeThread = (id: string, change: (thread: Thread) => Thread) =>
  void queryClient.setQueryData<Thread>(
    chatKeys.conversation(id),
    (thread) => thread && change(thread),
  );

/** The browser's time zone, in which Chat reads the person's days. */
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** What a message carries: its words, pictures by media ID and stored files. */
export type Outgoing = { content: string; images?: number[]; files?: ChatFile[] };
const asSent = ({ content, files, images }: Outgoing): ChatMessage => {
  const id = nextSending();
  // A turn of its own, so the reply before it reads as finished.
  return { content, files, id, images, role: "user", turn: `sending:${id}` };
};

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** A new chat's ID, as Studio makes them. */
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(26)), (n) => ALPHABET[n % 32]).join("");

/**
 * Starts a chat with all its settings and its first message, in one request. It opens at once
 * under its own ID, the message showing in it; `made` fails when Studio refuses it, and there is
 * then no such chat.
 */
export function startChat(
  setup: Omit<StudioRequest<"POST /api/plugins/chat/conversations">, "id" | "message">,
  message: Outgoing,
) {
  const id = newId();
  const shown = asSent(message);
  const end = markSending(id, shown.id);
  // A setting left out here is the account's or a preset's, which the first event brings.
  const settings = Object.fromEntries(Object.entries(setup).filter(([, v]) => v != null));
  const conversation = {
    ...settings,
    id,
    model: setup.model,
    status: "running",
    title: setup.title || "New Conversation",
    updatedAt: Date.now(),
  } as ChatConversation;
  queryClient.setQueryData<Thread>(chatKeys.conversation(id), {
    conversation,
    draft: null,
    messages: [shown],
    nextAfter: 0,
  });
  flush();
  const made = inTurn(id, () =>
    api.request("POST /api/plugins/chat/conversations", {
      body: {
        ...setup,
        id,
        message: { ...message, files: message.files?.map((f) => f.id), timeZone: timeZone() },
      },
    }),
  ).finally(end);
  return { id, made };
}
/** Drops a chat Studio never made. */
export const forgetChat = (id: string) =>
  queryClient.removeQueries({ queryKey: chatKeys.conversation(id) });

/**
 * Sends a message, which shows in its thread at once and goes again if it fails. Without the shared
 * failure toast: the thread shows a failed send in place, with the text put back.
 */
export async function sendMessage(
  id: string,
  { model, steer, ...message }: Outgoing & { model?: string; steer?: boolean },
) {
  const shown = asSent(message);
  const end = markSending(id, shown.id);
  let was: ChatConversation | undefined;
  changeThread(id, (thread) => {
    was = thread.conversation;
    // While a reply runs it waits below, as Studio's queue has it.
    const queue = was.status !== "running" ? undefined : steer ? "steer" : "next";
    return {
      ...thread,
      conversation: queue ? was : replying(was),
      messages: [...(thread.messages ?? []), { ...shown, queue }],
    };
  });
  flush();
  try {
    return await inTurn(id, () =>
      api.request("POST /api/plugins/chat/conversations/{id}/messages", {
        params: { id },
        body: {
          ...message,
          files: message.files?.map((f) => f.id),
          model,
          steer,
          timeZone: timeZone(),
        },
      }),
    );
  } catch (error) {
    changeThread(id, (thread) => ({
      ...thread,
      conversation:
        was && was.status !== "running"
          ? unless(thread.conversation, was, "running")
          : thread.conversation,
      messages: thread.messages?.filter((m) => m.id !== shown.id) ?? null,
    }));
    throw error;
  } finally {
    end();
  }
}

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
/**
 * Runs a call from the thread again as the person's own, with the arguments they changed; an
 * editor's failure shows in the editor.
 */
export const useRunCall = (inline = false) =>
  useMutation(() => ({
    meta: inline ? { inlineError: true } : undefined,
    mutationFn: (v: { id: string; callId: string; arguments?: JSONValue }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/calls/{callId}/run", {
        params: { id: v.id, callId: v.callId },
        body: { arguments: v.arguments },
      }),
  }));
/** Lets a held outside call run: once, or every time with `always`; the reply carries on. */
export const useAllowCall = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; callId: string; always: boolean }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/calls/{callId}/allow", {
        params: { id: v.id, callId: v.callId },
        body: { always: v.always },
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
/** Copies a chat up to a message into a new chat, which `onSuccess` opens. */
export const useForkChat = (onSuccess: (id: string) => void) =>
  useMutation(() => ({
    onSuccess: (c: ChatConversation) => onSuccess(c.id),
    mutationFn: (v: { id: string; messageId: number }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/fork", {
        params: { id: v.id },
        body: { messageId: v.messageId },
      }),
  }));
export type ChatChange = StudioRequest<"PUT /api/plugins/chat/conversations/{id}">;
/** Changes what `change` names on a conversation; the rest stays. */
export const updateChat = async (id: string, change: ChatChange) => {
  // A chat just started takes changes once Studio has made it.
  await sent(id);
  return api.request("PUT /api/plugins/chat/conversations/{id}", { params: { id }, body: change });
};
export const useUpdateChat = () => {
  const save = useMutation(() => ({
    mutationFn: (v: { id: string; change: ChatChange }) => updateChat(v.id, v.change),
  }));
  return {
    mutate: optimistic(
      save,
      ({ id, change }) =>
        patchCached<Thread>(chatKeys.conversation(id), (thread) => {
          const next = { ...thread.conversation } as Record<string, unknown>;
          // As the server has it, a model without them drops a preset's sampling and fallback.
          if (change.model)
            for (const k of ["fallbackModel", "temperature", "topP"]) delete next[k];
          for (const [k, v] of Object.entries(change))
            if (v !== undefined) next[k] = v ?? undefined;
          return { ...thread, conversation: next as ChatConversation };
        }).rollBack,
    ),
  };
};
/** Stores a PDF or text file for a message to carry, as its own file rather than pasted text. */
export const uploadChatFile = (file: File) =>
  api.request("POST /api/plugins/chat/files", { query: { name: file.name }, body: file });
/** Deletes conversations, each leaving the list at once and coming back if its own delete fails. */
export const useDeleteChats = () => {
  const remove = useMutation(() => ({
    mutationFn: (c: ChatConversation) =>
      api.request("DELETE /api/plugins/chat/conversations/{id}", { params: { id: c.id } }),
  }));
  return {
    mutate: async (list: ChatConversation[]) => {
      // Imported here so the plugin stays its own chunk; it is already loaded wherever chat shows.
      const { relist } = await import("./events");
      const each = optimistic(remove, (c: ChatConversation) => {
        relist(queryClient, c.id);
        return () => relist(queryClient, c.id, c);
      });
      return Promise.allSettled(list.map(each));
    },
  };
};

/** A new conversation's title: the first line of its first message. */
export const titleFrom = (message: string) => {
  const line = message.trim().split("\n")[0].trim();
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
};
