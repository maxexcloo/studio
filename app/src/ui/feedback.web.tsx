// Web confirmation and text prompt (shadcn alert dialogs), share (Web Share, else copy the link)
// and Sonner toasts for failures. The dialogs and Sonner load with their first use.
import { lazy, Suspense } from "react";

import { createStore } from "@/state/store";

import type { Confirm, ConfirmOptions, Notify, Prompt, PromptOptions, Share, Tap } from "./types";

export type ConfirmRequest = ConfirmOptions & { resolve: (ok: boolean) => void };
export type PromptRequest = PromptOptions & { resolve: (text: string | null) => void };

export const pending = createStore<ConfirmRequest | null>(null);
export const asking = createStore<PromptRequest | null>(null);
const used = createStore({ dialogs: false, toasts: false });
const Dialogs = lazy(() => import("./web/dialogs"));
const Toasts = lazy(() => import("./web/toasts"));

const use = (part: "dialogs" | "toasts") => {
  if (!used.get()[part]) used.set({ ...used.get(), [part]: true });
};

export const confirm: Confirm = (options) => {
  use("dialogs");
  return new Promise((resolve) => pending.set({ ...options, resolve }));
};

export const prompt: Prompt = (options) => {
  use("dialogs");
  return new Promise((resolve) => asking.set({ ...options, resolve }));
};

/** Mounts the dialogs and Sonner once something has asked for them. */
export function ConfirmHost() {
  const { dialogs, toasts } = used.use();
  return (
    <Suspense fallback={null}>
      {dialogs && <Dialogs />}
      {toasts && <Toasts />}
    </Suspense>
  );
}

function toast(message: string, error = false) {
  use("toasts");
  void import("./web/toasts").then(({ show }) => show({ error, message }));
}

export const share: Share = async ({ title, url }) => {
  const absolute = new URL(url, location.href).href;
  if (navigator.share) return navigator.share({ title, url: absolute }).catch(() => undefined);
  await navigator.clipboard.writeText(absolute);
  toast("Link copied");
};

/** Routine success shows in place; only failures and work that happens out of view toast. */
export const notify: Notify = (message, kind = "success") => {
  if (kind === "warning") toast(message, true);
};

export const tap: Tap = () => undefined;
