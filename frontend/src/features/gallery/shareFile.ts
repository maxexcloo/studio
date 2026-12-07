// Share on phones: the native share sheet with the file itself, as the old app offered.
import { useState } from "react";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { usePhone } from "../../ui/usePhone";

/** Whether the browser shares files of this type, probed with an empty one. */
function sharesFiles(type: string) {
  if (!navigator.canShare) return false;
  try {
    return navigator.canShare({ files: [new File([], "studio", { type })] });
  } catch {
    return false;
  }
}

/**
 * The file `href` serves, fetched as its menu opens (`prepare`) because the share sheet only opens
 * from the tap itself, and shared named `name`; `action` is absent where the browser can't share
 * files.
 */
export function useShareFile(href: string, name: string, type: string) {
  const phone = usePhone();
  const [fetched, setFetched] = useState<{ href: string; blob: Blob } | null>(null);
  const ready = fetched?.href === href ? fetched.blob : null;
  if (!phone || !sharesFiles(type)) return { prepare: undefined, action: undefined };
  const prepare = () => {
    if (ready) return;
    fetch(href)
      .then((response) => {
        if (!response.ok)
          throw new Error(`Studio couldn’t prepare this file (${response.status}).`);
        return response.blob();
      })
      .then((blob) => setFetched({ href, blob }))
      .catch(failure);
  };
  const action: Action = {
    id: "share-file",
    label: "Share",
    icon: icons.share,
    disabled: !ready,
    onClick: () =>
      void navigator
        .share({ files: [new File([ready!], name, { type })] })
        .catch((error: unknown) => {
          if (!(error instanceof DOMException && error.name === "AbortError")) failure(error);
        }),
  };
  return { prepare, action };
}
