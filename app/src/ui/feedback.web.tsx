// Web confirmation (a shadcn alert dialog), share (Web Share, else copy the link) and Sonner
// toasts for failures.
import { toast } from "sonner";

import { createStore } from "@/state/store";

import type { Confirm, ConfirmOptions, Notify, Share, Tap } from "./types";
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

const pending = createStore<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);

export const confirm: Confirm = (options) =>
  new Promise((resolve) => pending.set({ ...options, resolve }));

export function ConfirmHost() {
  const request = pending.use();
  const close = (ok: boolean) => {
    request?.resolve(ok);
    pending.set(null);
  };
  return (
    <AlertDialog onOpenChange={(open) => !open && close(false)} open={request !== null}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{request?.title}</AlertDialogTitle>
          <AlertDialogDescription>{request?.message}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => close(true)} variant="destructive">
            {request?.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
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
