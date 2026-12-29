// Chat on the data layer's keys and queries; its sync keeps conversations, threads and the streaming
// drafts current. What is added here is how long each reply thought and the reasoning kept above it.
import { type InfiniteData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import { createStore } from "solid-js";

import { api } from "../api/client";
import type {
  ChatConversation,
  ChatMessage,
  JSONValue,
  StoreChatPreset,
  StudioRequest,
} from "../api/types.gen";
import {
  chatKeys,
  type ChatView,
  chatQueries,
  type ConversationPage,
  type Drafts,
  type Thread,
} from "../data/plugins/chat/queries";
import { optimistic, queryClient, shared } from "./client";
import { onEvent } from "./events";
import { gated } from "./gate";
import { useModels } from "./models";
import { useObserved } from "./observed";
import { hasPlugin, patchCached, useMe } from "./settings";

/** A chat model; `images` says its card reads images, `documents` that it reads PDFs, `reasoning` that it thinks before replying, and `member` marks a pool's member, which a picker leaves out. */
export type ChatModel = {
  id: string;
  name: string;
  cloud: boolean;
  images: boolean;
  documents: boolean;
  reasoning: boolean;
  member: boolean;
  /** No administrator has reviewed its Library record, so pickers leave it out. */
  unreviewed: boolean;
  /** An administrator has turned it off, so pickers leave it out too. */
  disabled: boolean;
};
export type { Thread };

export const useChats = (view: () => ChatView = () => ({})) =>
  useInfiniteQuery(() => chatQueries.conversations(view()));
export const chatItems = (pages: InfiniteData<ConversationPage, unknown>) =>
  pages.pages.flatMap((p) => p.items ?? []);

/** The conversation with every message; a new one has none to read. */
export const useChat = (id: () => string) =>
  useQuery(() => {
    const options = chatQueries.conversation(id());
    return { ...options, enabled: id() !== "new" };
  });
/** Chat's models, asked for only while Chat runs: without it there are none, no default and no vision. */
const useModelsAnswer = () => {
  const me = useMe();
  return () =>
    gated(chatQueries.models(), hasPlugin(me, "chat"), {
      automatic: "",
      data: null,
      default: "",
      uncensored: "",
      vision: false,
    });
};
/** Radiance's chat models by name, then the Cloud plugin's. */
export const useChatModels = shared(() => {
  const models = useModelsAnswer();
  return useQuery(
    () => ({
      ...models(),
      select: (r) =>
        (r.data ?? []).flatMap((card) => {
          const c = card as {
            id?: string;
            name?: string;
            cloud?: boolean;
            member?: boolean;
            unreviewed?: boolean;
            disabled?: boolean;
            capabilities?: { image?: boolean; documents?: boolean; reasoning?: boolean };
          } | null;
          return c?.id
            ? [
                {
                  id: c.id,
                  name: c.name || c.id,
                  cloud: c.cloud === true,
                  images: c.capabilities?.image === true,
                  documents: c.capabilities?.documents === true,
                  reasoning: c.capabilities?.reasoning === true,
                  member: c.member === true,
                  unreviewed: c.unreviewed === true,
                  disabled: c.disabled === true,
                },
              ]
            : [];
        }) as ChatModel[],
    }),
    () => queryClient,
  );
});
/** A chat model's family as model menus head it: Cloud, its Radiance family, else Other. */
export function useChatFamily() {
  const models = useModels();
  return (m: ChatModel) =>
    m.cloud ? "Cloud" : (models.data?.find((x) => x.id === m.id)?.familyName ?? "Other");
}
/** The text model writers and new chats use when nobody chose one: Studio's text default, else assistant.model, else a loaded one. */
export const useTextModel = () => {
  const models = useModelsAnswer();
  return useQuery(() => ({ ...models(), select: (r) => r.default }));
};
/** The text model writers use in its place while the account has Uncensored Writing on; empty when none fits. */
export const useUncensoredTextModel = () => {
  const models = useModelsAnswer();
  return useQuery(() => ({ ...models(), select: (r) => r.uncensored }));
};
/** That model with no text model chosen at all, which Administration › Generation names beside Automatic. */
export const useAutomaticTextModel = () => {
  const models = useModelsAnswer();
  return useQuery(() => ({ ...models(), select: (r) => r.automatic }));
};
/** Whether the assistant has a model that reads images, which Inspect Image and Fix This need. */
export const useReadsImages = () => {
  const models = useModelsAnswer();
  return useQuery(() => ({ ...models(), select: (r) => r.vision }));
};
/** The IDs of the items a chat has made. */
export const chatResults = (id: string) => ({
  queryKey: ["plugin", "chat", "results", id],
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
/** Text and reasoning streaming in for each conversation's running turn. */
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

/** Starts a chat, which opens at once with no messages; its first message follows straight away. */
export const createChat = async (model: string, title: string) => {
  const c = await api.request("POST /api/plugins/chat/conversations", { body: { model, title } });
  queryClient.setQueryData(
    chatKeys.conversation(c.id),
    (old: object | undefined) => old ?? { conversation: c, messages: [], nextAfter: 0 },
  );
  return c;
};
/** The browser's time zone, in which Chat reads the person's days. */
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Sends without the shared failure toast: the thread shows a failed send in place, with the text put back. */
export const sendMessage = (
  id: string,
  body: {
    content: string;
    images?: number[];
    files?: number[];
    model?: string;
    steer?: boolean;
  },
) =>
  api.request("POST /api/plugins/chat/conversations/{id}/messages", {
    params: { id },
    body: { ...body, timeZone: timeZone() },
  });

export const useStop = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("POST /api/plugins/chat/conversations/{id}/stop", { params: { id } }),
  }));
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
/** Shows another version of a message; the thread follows it. */
export const useShowVersion = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; messageId: number }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/messages/{messageId}/version", {
        params: { id: v.id, messageId: String(v.messageId) },
      }),
  }));
/** Sends a waiting message into the reply at its next step, or straight away when none is running. */
export const useSteer = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; messageId: number }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/messages/{messageId}/steer", {
        params: { id: v.id, messageId: String(v.messageId) },
      }),
  }));
/** Deletes a message with its reply, or a reply alone. */
export const useDeleteMessage = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; messageId: number }) =>
      api.request("DELETE /api/plugins/chat/conversations/{id}/messages/{messageId}", {
        params: { id: v.id, messageId: String(v.messageId) },
      }),
  }));
export const useEditMessage = (onSuccess?: () => void) =>
  useMutation(() => ({
    onSuccess,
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
export const updateChat = (id: string, change: ChatChange) =>
  api.request("PUT /api/plugins/chat/conversations/{id}", { params: { id }, body: change });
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
      const { relist } = await import("../data/plugins/chat");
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
