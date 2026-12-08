// Share on phones: the native share sheet with the file itself, as the old app offered.
import { notifications } from "@mantine/notifications";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { usePhone } from "../../ui/usePhone";
import { itemAction } from "./itemActions";
import { shownId } from "./mediaSource";

/** Whether the browser shares these files. */
function sharesFiles(files: File[]) {
  if (!navigator.canShare) return false;
  try {
    return navigator.canShare({ files });
  } catch {
    return false;
  }
}

/** Whether the person closed the share sheet without sharing. */
const cancelled = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

/** Saves the file `href` serves as `name`, where the share sheet won't open. */
function saveFile(href: string, name: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  link.click();
}

/**
 * The file `href` serves, fetched as its menu opens (`prepare`), or at once while `early`, because
 * the share sheet only opens from the tap itself, and shared named `name`, else downloaded;
 * `action` is absent where the browser can't share files.
 */
export function useShareFile(href: string, name: string, type: string, early = false) {
  const phone = usePhone();
  const [fetched, setFetched] = useState<{ href: string; blob: Blob } | null>(null);
  const fetching = useRef<string>(undefined);
  const ready = fetched?.href === href ? fetched.blob : null;
  const able = phone && sharesFiles([new File([], "studio", { type })]);
  const prepare = (quiet = false) => {
    if (ready || fetching.current === href) return;
    fetching.current = href;
    fetch(href)
      .then((response) => {
        if (!response.ok)
          throw new Error(`Studio couldn’t prepare this file (${response.status}).`);
        return response.blob();
      })
      .then((blob) => setFetched({ href, blob }))
      .catch((error: unknown) => {
        if (!quiet) failure(error);
      })
      .finally(() => {
        if (fetching.current === href) fetching.current = undefined;
      });
  };
  const prepareEarly = useEffectEvent(() => prepare(true));
  useEffect(() => {
    if (early && able) prepareEarly();
  }, [early, able, href]);
  if (!able) return { prepare: undefined, action: undefined };
  const action: Action = {
    id: "share-file",
    label: "Share",
    icon: icons.share,
    disabled: !ready,
    onClick: () =>
      void navigator
        .share({ files: [new File([ready!], name, { type })] })
        .catch((error: unknown) => cancelled(error) || saveFile(href, name)),
  };
  return { prepare: () => prepare(), action };
}

/** Studio shares up to this many items at once. */
const shareLimit = 20;

/**
 * The selection's Download, with Share beside it on phones that share files. The files, each an
 * upscale while Show Upscale is on, are fetched as the menu opens so the Share tap itself opens
 * the share sheet; where the browser won't share them, Share downloads them instead. `count` is
 * every selected item, loaded or not.
 */
export function useSelectionShare(
  items: StoreMedia[],
  count: number,
  upscaled: boolean,
  { busy, download, settle }: { busy: boolean; download: () => void; settle: () => void },
): Action {
  const phone = usePhone();
  const key = items.map((item) => shownId(item, upscaled)).join(" ");
  const [fetched, setFetched] = useState<{ key: string; files: File[] } | null>(null);
  const ready = fetched?.key === key ? fetched.files : null;
  const fits = count <= shareLimit;
  if (!phone || !("share" in navigator))
    return itemAction("share", {
      label: "Download",
      icon: icons.download,
      disabled: busy,
      onClick: download,
    });
  const prepare = () =>
    void Promise.all(
      items.map(async (item) => {
        const response = await fetch(`/api/media/${shownId(item, upscaled)}/file`);
        if (!response.ok)
          throw new Error(`Studio couldn’t prepare these files (${response.status}).`);
        const blob = await response.blob();
        const name = `Studio ${item.id}.${blob.type.split("/")[1] ?? "bin"}`;
        return new File([blob], name, { type: blob.type });
      }),
    )
      .then((files) => setFetched({ key, files }))
      .catch(failure);
  const share = () => {
    if (!fits)
      return notifications.show({ message: `Choose up to ${shareLimit} items at a time.` });
    if (!ready) return;
    if (!sharesFiles(ready)) return download();
    void navigator.share({ files: ready }).then(settle, (error) => cancelled(error) || download());
  };
  return itemAction("share", {
    loading: busy,
    onOpen: fits && !ready ? prepare : undefined,
    menu: [
      [
        { id: "download", label: "Download", icon: icons.download, onClick: download },
        {
          id: "share-files",
          label: "Share",
          icon: icons.share,
          disabled: fits && !ready,
          onClick: share,
        },
      ],
    ],
  });
}
