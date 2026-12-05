import "./web.css";
import { Asset } from "expo-asset";
import { type ReactNode, useEffect } from "react";
import { Toaster } from "sonner";

import { ConfirmHost } from "./feedback";

// Metro does not rewrite url() in CSS, so Geist's variable font is loaded as an asset instead of
// through @fontsource's stylesheet.
const geist = new FontFace(
  "Geist Variable",
  `url(${Asset.fromModule(require("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2")).uri})`,
  { display: "swap", weight: "100 900" },
);
document.fonts.add(geist);
void geist.load();

/** Sizes the app to the visual viewport, so the prompt bar sits on the on-screen keyboard. */
function useVisualViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const fit = () =>
      document.documentElement.style.setProperty("--app-height", `${viewport.height}px`);
    fit();
    viewport.addEventListener("resize", fit);
    return () => viewport.removeEventListener("resize", fit);
  }, []);
}

// Legacy's banner, as Sonner's unstyled toast: one compact line at the top right under the
// header, solid raised with a hairline; a failure carries a red dot rather than a colour bar.
const toastClasses = {
  actionButton:
    "h-7 shrink-0 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground",
  closeButton: "text-muted-foreground",
  error: "before:size-2 before:shrink-0 before:rounded-full before:bg-bad",
  icon: "hidden",
  title: "text-sm",
  toast:
    "flex min-h-11 w-80 max-w-[calc(100vw-2rem)] items-center gap-2.5 rounded-lg border bg-popover px-3.5 py-2.5 text-popover-foreground shadow-md",
};

export function Root({ children }: { children: ReactNode }) {
  useVisualViewport();
  return (
    <>
      {children}
      <ConfirmHost />
      <Toaster
        offset={{ right: 16, top: "calc(68px + env(safe-area-inset-top) + 8px)" }}
        mobileOffset={{ top: "calc(68px + env(safe-area-inset-top) + 8px)" }}
        position="top-right"
        swipeDirections={["top", "right"]}
        theme="system"
        toastOptions={{ classNames: toastClasses, unstyled: true }}
      />
    </>
  );
}
