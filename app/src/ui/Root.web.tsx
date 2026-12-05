import "./web.css";
import { Asset } from "expo-asset";
import { type ReactNode, useEffect } from "react";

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

export function Root({ children }: { children: ReactNode }) {
  useVisualViewport();
  return (
    <>
      {children}
      <ConfirmHost />
    </>
  );
}
