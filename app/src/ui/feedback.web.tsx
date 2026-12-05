// Web confirmation and text prompt (shadcn alert dialogs), share (Web Share, else copy the link)
// and Sonner toasts for failures. The dialogs and Sonner load with their first use.
import { lazy, Suspense, useEffect } from "react";

import { createStore } from "@/state/store";

import type { Confirm, ConfirmOptions, Notify, Prompt, PromptOptions, Share, Tap } from "./types";

export type ConfirmRequest = ConfirmOptions & { resolve: (ok: boolean) => void };
export type PromptRequest = PromptOptions & { resolve: (text: string | null) => void };

export const pending = createStore<ConfirmRequest | null>(null);
export const asking = createStore<PromptRequest | null>(null);
/** Whether a confirmation or text prompt is open; whatever asked for it stays as it was. */
export const questionOpen = () => pending.get() !== null || asking.get() !== null;
const used = createStore({ dialogs: false, toasts: false });
const Dialogs = lazy(() => import("./web/popups").then((module) => ({ default: module.Dialogs })));
const Toasts = lazy(() => import("./web/popups").then((module) => ({ default: module.Toasts })));

const want = (part: "dialogs" | "toasts") => {
  if (!used.get()[part]) used.set({ ...used.get(), [part]: true });
};

export const confirm: Confirm = (options) => {
  want("dialogs");
  return new Promise((resolve) => pending.set({ ...options, resolve }));
};

export const prompt: Prompt = (options) => {
  want("dialogs");
  return new Promise((resolve) => asking.set({ ...options, resolve }));
};

/** Mounts the dialogs and Sonner once something has asked for them. */
export function ConfirmHost() {
  const { dialogs, toasts } = used.useValue();
  // Fetch these shortly after start, so a notice still shows when the network has since failed
  // and the first sheet (such as the phone composer) opens at once.
  useEffect(() => {
    const prefetch = () => void import("./web/popups");
    const timer = setTimeout(prefetch, 3000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Suspense fallback={null}>
      {dialogs && <Dialogs />}
      {toasts && <Toasts />}
    </Suspense>
  );
}

function toast(message: string, error = false, undo?: () => void) {
  want("toasts");
  void import("./web/popups").then(({ show }) => show({ error, message, undo }));
}

export const share: Share = async ({ title, url }) => {
  const absolute = new URL(url, location.href).href;
  if (navigator.share) return navigator.share({ title, url: absolute }).catch(() => undefined);
  await navigator.clipboard.writeText(absolute);
  toast("Link copied");
};

/** Routine success shows in place; only failures, Undo offers and unseen work toast. */
export const notify: Notify = (message, kind = "success", undo) => {
  if (kind === "warning") toast(message, true);
  else if (undo) toast(message, false, undo);
};

export const tap: Tap = () => undefined;
