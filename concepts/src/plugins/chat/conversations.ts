// Sample conversations for the Chats and Chat spaces. Sample data only: replies are canned.
import { useSyncExternalStore } from "react";

export type Message = { from: "studio" | "you"; text: string };
export type Conversation = { id: string; messages: Message[]; title: string };

type State = { conversations: Conversation[]; current: string };

const REPLY = "Here is a plan: three variations at portrait size, then we refine the best.";
const seed = (id: string, title: string, question: string, answer: string): Conversation => ({
  id,
  messages: [
    { from: "you", text: question },
    { from: "studio", text: answer },
  ],
  title,
});

const listeners = new Set<() => void>();
let state: State = {
  conversations: [
    { id: "new", messages: [], title: "New Chat" },
    seed(
      "harbour",
      "Harbour Mornings",
      "Moodboard for the harbour series",
      "Six frames: low fog, warm sodium light and long exposures on the water.",
    ),
    seed(
      "garden",
      "Lunar Garden",
      "Iterating on the lunar garden prompt",
      "Try silver foliage under a cold moon, then raise the guidance for sharper leaves.",
    ),
    seed(
      "loops",
      "Video Loops",
      "Make the lantern clip loop seamlessly",
      "Matched first and last frames; the four-second loop is ready to review.",
    ),
    seed(
      "upscaler",
      "Upscaler Notes",
      "Which upscaler suits film grain?",
      "The gentle model keeps grain; the sharp one smooths it into plastic.",
    ),
  ],
  current: "new",
};
let serial = 0;

function set(next: State) {
  state = next;
  for (const listener of listeners) listener();
}

/** Opens a conversation in the Chat space. */
export const openConversation = (id: string) => set({ ...state, current: id });

/** Starts an empty conversation, reusing the current one if it is still empty. */
export function newConversation() {
  const current = state.conversations.find((conversation) => conversation.id === state.current);
  if (current?.messages.length === 0) return;
  serial += 1;
  const id = `chat-${serial}`;
  set({
    conversations: [{ id, messages: [], title: "New Chat" }, ...state.conversations],
    current: id,
  });
}

/** Sends a message in the current conversation; its first message titles it. */
export function send(text: string) {
  set({
    ...state,
    conversations: state.conversations.map((conversation) =>
      conversation.id === state.current
        ? {
            ...conversation,
            messages: [
              ...conversation.messages,
              { from: "you", text },
              { from: "studio", text: REPLY },
            ],
            title: conversation.messages.length === 0 ? text : conversation.title,
          }
        : conversation,
    ),
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useConversations() {
  const { conversations, current } = useSyncExternalStore(subscribe, () => state);
  return {
    current: conversations.find((conversation) => conversation.id === current),
    recent: conversations.filter((conversation) => conversation.messages.length > 0),
  };
}
