// Web confirmation and text prompt (shadcn alert dialogs), share (Web Share, else copy the link)
// and Sonner toasts for failures.
import { useState } from "react";
import { toast } from "sonner";

import { createStore } from "@/state/store";

import type { Confirm, ConfirmOptions, Notify, Prompt, PromptOptions, Share, Tap } from "./types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./web/alert-dialog";
import { Input } from "./web/input";

const pending = createStore<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);

export const confirm: Confirm = (options) =>
  new Promise((resolve) => pending.set({ ...options, resolve }));

const asking = createStore<(PromptOptions & { resolve: (text: string | null) => void }) | null>(
  null,
);

export const prompt: Prompt = (options) =>
  new Promise((resolve) => asking.set({ ...options, resolve }));

/** Mounted with the confirm host; a new request remounts the form with its own value. */
function PromptForm({
  request,
}: {
  request: PromptOptions & { resolve: (text: string | null) => void };
}) {
  const [text, setText] = useState(request.value ?? "");
  const close = (value: string | null) => {
    request.resolve(value);
    asking.set(null);
  };
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) close(text.trim());
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{request.title}</AlertDialogTitle>
        {request.message && <AlertDialogDescription>{request.message}</AlertDialogDescription>}
      </AlertDialogHeader>
      <Input
        aria-label={request.title}
        autoFocus
        onChange={(event) => setText(event.target.value)}
        placeholder={request.placeholder}
        value={text}
      />
      <AlertDialogFooter>
        <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
        <AlertDialogAction disabled={!text.trim()} type="submit">
          {request.confirm}
        </AlertDialogAction>
      </AlertDialogFooter>
    </form>
  );
}

function PromptHost() {
  const request = asking.use();
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (open || !request) return;
        request.resolve(null);
        asking.set(null);
      }}
      open={request !== null}
    >
      <AlertDialogContent size="sm">
        {request && <PromptForm request={request} />}
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ConfirmHost() {
  const request = pending.use();
  const close = (ok: boolean) => {
    request?.resolve(ok);
    pending.set(null);
  };
  return (
    <>
      <PromptHost />
      <AlertDialog onOpenChange={(open) => !open && close(false)} open={request !== null}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{request?.title}</AlertDialogTitle>
            <AlertDialogDescription>{request?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{request?.cancel ?? "Cancel"}</AlertDialogCancel>
            <AlertDialogAction onClick={() => close(true)} variant="destructive">
              {request?.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export const share: Share = async ({ title, url }) => {
  const absolute = new URL(url, location.href).href;
  if (navigator.share) return navigator.share({ title, url: absolute }).catch(() => undefined);
  await navigator.clipboard.writeText(absolute);
  toast("Link copied");
};

/** Routine success shows in place; only failures and work that happens out of view toast. */
export const notify: Notify = (message, kind = "success") => {
  if (kind === "warning") toast.error(message);
};

export const tap: Tap = () => undefined;
