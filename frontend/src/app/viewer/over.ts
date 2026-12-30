import { useLocation, useNavigate } from "@solidjs/router";
import { createSignal } from "solid-js";

import { browsing, setBrowsing, viewing } from "../browse/browsing";
import { isViewer } from "./viewer-link";

/** Whether the composer is open over a viewer or a comparison. */
export const [composing, setComposing] = createSignal(false);
/** The picture whose mask is painted over a viewer, and what takes the mask. */
export const [masking, setMasking] = createSignal<{ id: number; use: (mask: string) => void }>();

/** Whether a viewer, Studio's or Browse's, or a comparison is what shows on top. */
export function useOverViewer() {
  const location = useLocation();
  return () =>
    browsing()
      ? viewing()
      : isViewer(location.pathname) || location.pathname.startsWith("/compare/");
}

/** Opens the composer on the draft: over a viewer or comparison, which stays as it is beneath, else as its page. */
export function useOpenComposer() {
  const navigate = useNavigate(),
    over = useOverViewer();
  return () => {
    if (over()) return void setComposing(true);
    setBrowsing(undefined);
    navigate("/create");
  };
}
