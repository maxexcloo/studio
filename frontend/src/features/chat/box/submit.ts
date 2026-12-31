import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createSignal, onCleanup } from "solid-js";

import { StudioError } from "../../../api/client";
import { handover, setHandover } from "../../../app/openers/handover";
import { page } from "../../../app/pages/pages";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { toast } from "../../../ui/notices/toast";
import { setCurrent } from "../conversation/current";
import { forgetChat, type Outgoing, sendMessage, startChat, titleFrom } from "../conversation/send";
import type { useSetup } from "../setup/setup";
import {
  attachAgain,
  type Attachment,
  moveAttachments,
  type useAttachments,
} from "../unsent/attachments";
import { saveUnsentNow, type useTyping } from "../unsent/typing";
import { forgetUnsent, noteReturned, saveUnsent, setPutBack, unsentText } from "../unsent/unsent";

/** A failed send, shown in the chat it was sent from ("new" for one that never started). */
export type Failure = { chat: string; message: string; retry: () => void };

/** Attachments put back after a failed send, a refused kind marked with the reason. */
const putBack = (items: Attachment[], e: unknown) => {
  const refused = e instanceof StudioError && e.field;
  return items.map((a) =>
    (refused === "files" && a.file) || (refused === "images" && a.url)
      ? { ...a, error: (e as Error).message }
      : a,
  );
};
const joined = (...parts: (string | undefined)[]) =>
  parts.filter((part) => part?.trim()).join("\n\n");

/**
 * Sends what the message box holds, to the open chat or as a new one's first message. One that fails
 * goes back to the chat it was written in, before anything typed there since: to the box if that chat
 * is still open in it, else to the chat's unsent text.
 */
export function useSubmit(
  /** The open chat; "new" for one not yet started. */
  props: { id: string; onFailure: (f?: Failure) => void; onSend: () => void },
  { text, flush, show, clear }: ReturnType<typeof useTyping>,
  { attachments, setAttachments, leaveWith, uploading }: ReturnType<typeof useAttachments>,
  { model, readsImages, readsDocuments, take }: ReturnType<typeof useSetup>,
  /** Why nothing can be sent for want of a model. */
  noModel: () => string | undefined,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const fresh = () => props.id === "new";
  // Images or PDFs the model can't read stay attached, hidden and unsent, for a model that can.
  const readable = () =>
    attachments().filter((a) => (readsImages() || !a.url) && (readsDocuments() || !a.pdf));
  // This box may be gone, an Iterate session open in its chat's place, by the time a send it started fails.
  let gone = false;
  onCleanup(() => (gone = true));
  /** The chat Studio is still making, which takes its next message once it has. */
  const [making, setMaking] = createSignal<string>();
  /** The chat Studio refused to make, put right once its address has gone. */
  let refused: { id: string; failure: Failure } | undefined;
  /** The chats this box has shown. */
  const opened = new Set<string>();
  const go = (to: string) =>
    navigate(`/chat/${to}`, {
      replace: true,
      scroll: false,
      state: history.state?.fromChats ? { fromChats: true } : undefined,
    });
  /** A chat refused as another page shows; going back to its address opens New Chat. */
  const [behind, setBehind] = createSignal<string>();
  createEffect(
    () => behind() === props.id && location.pathname === `/chat/${props.id}`,
    (back) => {
      if (back) go("new");
    },
  );

  const send = async (steer = false) => {
    const content = text().trim(),
      items = readable(),
      using = model();
    if ((!content && !items.length) || uploading() || making() === props.id) return;
    const blocked = noModel();
    if (blocked) return void toast.error(blocked);
    const message: Outgoing = {
      content:
        content +
        items
          .filter((a) => a.text !== undefined)
          .map((a) => `\n\n\`\`\`${a.name}\n${a.text}\n\`\`\``)
          .join(""),
      images: items.flatMap((a) => (a.id ? [a.id] : [])),
      files: items.flatMap((a) => (a.stored ? [a.stored] : [])),
    };
    setAttachments((l) => l.filter((a) => !items.includes(a)));
    clear();
    props.onFailure(undefined);
    props.onSend();
    if (fresh()) return start(content, message, items, using);
    // The chat the message belongs to, which may no longer be the open one once the request ends.
    const id = props.id;
    /** Puts the message back as its chat's unsent text, before any typed since. */
    const restore = () => {
      flush();
      const back = joined(content, unsentText(id));
      noteReturned(id, back);
      saveUnsentNow(id, back);
      return back;
    };
    // Once: the reload that follows cuts the request off, which would fail it and put it back again.
    let left = false;
    const answered = onAccountReset(() => {
      left = true;
      restore();
    });
    try {
      await sendMessage(id, { ...message, model: using, steer: steer || undefined });
      // After any save still under way, whose text this message has just sent.
      void saveUnsent(id);
    } catch (e) {
      if (left) return;
      const reason = (e as Error).message,
        back = restore();
      attachAgain(id, putBack(items, e));
      // Another chat open by now stays as it is; what was sent waits in its own.
      if (gone || props.id !== id) {
        setPutBack({ chat: id });
        toast.error(`Your message wasn't sent and waits in its chat. ${reason}`);
        return;
      }
      show(back);
      props.onFailure({ chat: id, message: reason, retry: () => void send(steer) });
    } finally {
      answered();
    }
  };
  /** Starts a chat with its first message; it opens at once, and one Studio refuses goes back to New Chat. */
  const start = async (content: string, message: Outgoing, items: Attachment[], using: string) => {
    // Sending clears a chat's saved message; a new chat's is the account's to clear.
    void saveUnsent("new");
    const setup = take();
    const { id, made } = startChat(
      { ...setup.own, model: using, title: titleFrom(content) },
      message,
    );
    setMaking(id);
    leaveWith(id);
    setHandover(undefined);
    setup.clear();
    go(id);
    /** Puts the message back in New Chat, with what was typed in either chat since. */
    const restore = () => {
      flush();
      const back = joined(content, unsentText(id), unsentText("new"));
      noteReturned("new", back);
      saveUnsentNow("new", back);
      forgetUnsent(id);
    };
    // Once, as in `send`.
    let left = false;
    const answered = onAccountReset(() => {
      left = true;
      restore();
    });
    try {
      await made;
      setMaking((now) => (now === id ? undefined : now));
      void saveUnsent(id);
    } catch (e) {
      if (left) return;
      setMaking((now) => (now === id ? undefined : now));
      const reason = (e as Error).message;
      const open = gone ? window.location.pathname === `/chat/${id}` : props.id === id;
      restore();
      moveAttachments(id, "new", putBack(items, e));
      setup.putBack();
      const failure = { chat: "new", message: reason, retry: () => void send() };
      const waits = `Your message wasn't sent and waits in New Chat. ${reason}`;
      if (open && !gone) {
        refused = { id, failure };
        if (page() === "chat") go("new");
        else {
          setBehind(id);
          // Chat itself opens there too.
          setCurrent("new");
          toast.error(waits);
        }
        return;
      }
      setPutBack({ chat: "new" });
      setTimeout(() => forgetChat(id));
      // Refused before its address opened, which must not follow, unless another page has by now.
      if (!gone && !opened.has(id) && window.location.pathname.startsWith("/chat")) {
        go("new");
        props.onFailure(failure);
        return;
      }
      if (open) go("new");
      toast.error(waits);
    } finally {
      answered();
    }
  };
  // A handover that asks to send goes as soon as a chat model is chosen.
  createEffect(
    () => fresh() && handover()?.send && !!model(),
    (ready) => {
      if (ready) void send();
    },
  );
  return {
    send,
    readable,
    /** Whether something is written or attached that can go now. */
    sendable: () =>
      !((!text().trim() && !readable().length) || !model() || uploading() || making() === props.id),
    /** Another chat is open: one refused, whose address has now gone, has New Chat say why. */
    moved: (id: string) => {
      opened.add(id);
      if (!refused || id === refused.id) return;
      const { failure, id: gone } = refused;
      refused = undefined;
      setBehind(undefined);
      setTimeout(() => forgetChat(gone));
      if (id === "new") props.onFailure(failure);
    },
  };
}
