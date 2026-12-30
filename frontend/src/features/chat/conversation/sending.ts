import type { ChatConversation, ChatMessage } from "../../../api/types.gen.ts";
// What a thread shows before Studio answers: the messages being sent, and what a delete, an edit or
// a version takes away. All of it is plain changes to a thread's messages, made in
// send.ts and messages.ts.
import { onAccountReset } from "../../../lib/saved/account-reset";

type HasId = Pick<ChatMessage, "id">;

/** A message as this browser shows it before Studio has saved it, its ID below zero until then. */
export const isSending = (message: HasId) => message.id < 0;
let last = 0;
/** The ID the next message sent shows under. */
export const nextSending = () => --last;

/** The messages being sent, by conversation, each until Studio answers it. */
const underWay = new Map<string, Set<number>>();
export const underWayIn = (id: string): ReadonlySet<number> => new Set(underWay.get(id));
/** Marks a message as being sent, for a thread read again meanwhile to keep; returns its end. */
export function markSending(id: string, message: number) {
  const ids = underWay.get(id) ?? new Set();
  underWay.set(id, ids.add(message));
  return () => {
    ids.delete(message);
    if (!ids.size && underWay.get(id) === ids) underWay.delete(id);
  };
}

const sends = new Map<string, Promise<unknown>>();
/** Settles once Studio has answered every message being sent to a chat, a new chat's first included. */
export const sent = (id: string): Promise<unknown> => sends.get(id) ?? Promise.resolve();
/** Sends to a chat after what is already being sent to it, so its messages arrive in order. */
export function inTurn<T>(id: string, send: () => Promise<T>): Promise<T> {
  const answer = sends.has(id) ? sent(id).then(send) : send();
  const settled: Promise<unknown> = answer
    .catch(() => {})
    .then(() => {
      if (sends.get(id) === settled) sends.delete(id);
    });
  sends.set(id, settled);
  return answer;
}

/** The rows messages show in, by ID, where that isn't their own. */
const rows = new Map<number, number>();
onAccountReset(() => {
  rows.clear();
  sends.clear();
  underWay.clear();
});
/** The row a message shows in: a saved one keeps the row it was sent from, and an edit the one it edits. */
export const rowOf = (message: HasId) => rows.get(message.id) ?? message.id;
/** Shows `message` in the row that shows `as`. */
export const keepRow = (message: number, as: number) => void rows.set(message, rows.get(as) ?? as);

const ids = (list: (number | HasId)[] | null | undefined) =>
  (list ?? []).map((each) => (typeof each === "number" ? each : each.id)).join();
/** The message being sent that Studio saved as `saved`, among a thread's. */
export const sentAs = (messages: ChatMessage[], saved: ChatMessage) =>
  saved.role !== "user"
    ? undefined
    : messages.find(
        (each) =>
          isSending(each) &&
          (each.content ?? "").trim() === (saved.content ?? "").trim() &&
          ids(each.images) === ids(saved.images) &&
          ids(each.files) === ids(saved.files),
      );

/** Puts a saved message in a thread: over itself, over the one it was sent as, or at its end. */
export function withMessage(messages: ChatMessage[], message: ChatMessage) {
  const at = messages.some((each) => each.id === message.id)
    ? message.id
    : sentAs(messages, message)?.id;
  if (at === undefined) return [...messages, message];
  if (at !== message.id) keepRow(message.id, at);
  return messages.map((each) => (each.id === at ? message : each));
}

/** A conversation as it is while the message just sent waits for its reply. */
export const replying = (c: ChatConversation): ChatConversation => ({
  ...c,
  error: undefined,
  next: undefined,
  status: "running",
});
/** A conversation whose send or stop failed, as `was` unless a turn has started or ended since. */
export const unless = (
  c: ChatConversation,
  was: ChatConversation,
  shown: ChatConversation["status"],
): ChatConversation =>
  c.status === shown && c.turn === was.turn
    ? { ...c, error: was.error, next: was.next, status: was.status, waiting: was.waiting }
    : c;

/**
 * The messages a delete takes with it, as Studio's `removeTurn` does: a queued one alone, else a
 * message with its reply or a reply alone, and all that follows where another version takes its place.
 */
export function deletedWith(messages: ChatMessage[], id: number): ChatMessage[] {
  const asked = messages.find((m) => m.id === id);
  if (!asked) return [];
  if (asked.queue) return [asked];
  const line = messages.filter((m) => !m.queue);
  let from = line.indexOf(asked);
  if (asked.role !== "user") while (from > 0 && line[from - 1]!.role !== "user") from--;
  let to = from + 1;
  while (to < line.length && line[to]!.role !== "user") to++;
  return line.slice(from, (line[from]!.versions?.count ?? 1) > 1 ? undefined : to);
}

/** Messages with those a change took away put back in their places, but any that came back since. */
export function putBack(messages: ChatMessage[], gone: ChatMessage[]) {
  const held = new Set(messages.map((m) => m.id));
  const place = (m: ChatMessage) => (isSending(m) ? Number.MAX_SAFE_INTEGER + m.id : m.id);
  return [...messages, ...gone.filter((m) => !held.has(m.id))].sort((a, b) =>
    isSending(a) && isSending(b) ? b.id - a.id : place(a) - place(b),
  );
}

/** Messages whose stepper stands at the version asked for, before its words arrive. */
export const atVersion = (messages: ChatMessage[], id: number) =>
  messages.map((m) => {
    const at = m.versions?.ids?.indexOf(id) ?? -1;
    return at < 0 ? m : { ...m, versions: { ...m.versions!, index: at + 1 } };
  });
