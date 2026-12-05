// Sonner, loaded with the first notice. Notices raised while it loads wait until the Toaster has
// mounted, since Sonner keeps only the toasts raised after that.
import { useEffect } from "react";
import { Toaster, toast } from "sonner";

type Notice = { error: boolean; message: string; undo?: (() => void) | undefined };

let mounted = false;
const waiting: Notice[] = [];

const raise = ({ error, message, undo }: Notice) =>
  error
    ? toast.error(message)
    : toast(message, undo ? { action: { label: "Undo", onClick: undo } } : undefined);

export function show(notice: Notice) {
  if (mounted) raise(notice);
  else waiting.push(notice);
}

// Legacy's banner, as Sonner's unstyled toast: one compact line at the top right under the
// header, solid raised with a hairline; a failure carries a red dot rather than a colour bar.
const classNames = {
  actionButton:
    "h-7 shrink-0 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground",
  closeButton: "text-muted-foreground",
  error: "before:size-2 before:shrink-0 before:rounded-full before:bg-bad",
  icon: "hidden",
  title: "text-sm",
  toast:
    "flex min-h-11 w-80 max-w-[calc(100vw-2rem)] items-center gap-2.5 rounded-lg border bg-popover px-3.5 py-2.5 text-popover-foreground shadow-md",
};

export default function Toasts() {
  useEffect(() => {
    mounted = true;
    for (const notice of waiting.splice(0)) raise(notice);
  }, []);
  return (
    <Toaster
      offset={{ right: 16, top: "calc(68px + env(safe-area-inset-top) + 8px)" }}
      mobileOffset={{ top: "calc(68px + env(safe-area-inset-top) + 8px)" }}
      position="top-right"
      swipeDirections={["top", "right"]}
      theme="system"
      toastOptions={{ classNames, unstyled: true }}
    />
  );
}
