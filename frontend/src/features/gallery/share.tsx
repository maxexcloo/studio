// Copy ▾, Download and Share: copies, links to a public page, files and the native share sheet.
import { Share } from "lucide";
import { createEffect, Show } from "solid-js";

import { api } from "../../api/client";
import { fileUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { desktop } from "../../lib/viewport";
import { fetchDetail, hasLinks, revokeShares, shareLink } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { outputRows, settingRows, timingRows } from "../viewer/facts";

/** Saves a file under its own name. */
export function save(url: string, name: string) {
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
}
/** An item's download is its upscale when it has one. */
const fileOf = (m: StoreMedia) => fileUrl({ id: m.upscaleId || m.id });
// A list's copy of an item lacks the name its original came with until the item's own read lands.
export const download = async (m: StoreMedia) =>
  save(
    fileOf(m),
    m.fileName ||
      (await fetchDetail(m.id).catch(() => undefined))?.fileName ||
      `${m.title}.${m.kind === "video" ? "mp4" : "webp"}`,
  );

/** One item downloads as itself; several, as ZIPs of up to 100 that Studio streams, upscales in place. */
export function downloadAll(list: StoreMedia[]) {
  if (list.length === 1) return download(list[0]);
  for (let i = 0; i < list.length; i += MAX_SELECTION)
    save(
      api.url("GET /api/gallery/export", {
        query: {
          ids: list
            .slice(i, i + MAX_SELECTION)
            .map((m) => m.id)
            .join(","),
          upscaled: "true",
        },
      }),
      "Studio Export.zip",
    );
}
const MAX_SELECTION = 100;

/** The details line Copy Details puts on the clipboard. */
/** Every Details value as "Label: value" lines, empty ones left out. */
export function details(m: StoreMedia) {
  const p = m.settings;
  const rows: [string, string | undefined][] = [
    ["Title", m.title],
    ["Prompt", m.prompt],
    ["Negative", p.negative],
    ["Caption", m.caption],
    ["Tags", m.tags?.join(", ")],
    ["Notes", m.notes],
    ["Model", m.modelName],
    ["Ran On", p.served && p.served !== m.model ? p.served : undefined],
    ["Fallback", m.fallback],
    ["LoRAs", p.loras?.map((l) => `${m.loraNames?.[l.name] ?? l.name} ${l.strength}`).join(", ")],
    ...settingRows(m),
    ...outputRows(m),
    ...timingRows(m),
    ["Made From", m.parentId ? String(m.parentId) : undefined],
  ];
  return rows
    .filter(([, v]) => v)
    .map(([label, v]) => `${label}: ${v}`)
    .join("\n");
}

/** The file for the share sheet, fetched ahead of the tap: iOS ends the tap's activation while a file downloads. */
const files = new Map<number, Promise<File>>();
function prepare(m: StoreMedia) {
  let file = files.get(m.id);
  if (!file) {
    file = fetch(fileOf(m))
      .then((r) => r.blob())
      .then((blob) => new File([blob], m.fileName || m.title, { type: m.mime }));
    file.catch(() => files.delete(m.id));
    files.set(m.id, file);
    // Only the latest few stay.
    for (const id of [...files.keys()].slice(0, -MAX_SHARE)) files.delete(id);
  }
  return file;
}
const MAX_SHARE = 20;
const canShareFiles = () => !desktop() && "share" in navigator && "canShare" in navigator;

/** The phone share sheet with the files themselves, or a download where sharing files isn't possible; false when closed unshared. */
async function shareFiles(list: StoreMedia[]) {
  try {
    const picked = await Promise.all(list.map(prepare));
    if (navigator.canShare?.({ files: picked })) {
      await navigator.share({ files: picked, title: list[0].title });
      return true;
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") return false;
  }
  downloadAll(list);
  return true;
}

/** Share beside Download for a selection of up to 20 items on a phone that shares files; its files are fetched as it shows. */
export function ShareSelected(props: { picked: StoreMedia[]; done: () => void }) {
  const fits = () => props.picked.length <= MAX_SHARE;
  createEffect(
    () => (fits() ? props.picked : []),
    (list) => void list.forEach((m) => prepare(m).catch(() => {})),
  );
  return (
    <Show when={canShareFiles()}>
      <ActionButton
        label="Share"
        disabled={!fits()}
        onClick={() => void shareFiles(props.picked).then((shared) => shared && props.done())}
      >
        <Icon of={Share} />
      </ActionButton>
    </Show>
  );
}

/** Share for a phone's overflow menu; nothing where files can't be shared. */
export function shareItem(chosen: () => StoreMedia[], keep: (ids: number[]) => void): MenuItem[] {
  if (!canShareFiles()) return [];
  const picked = chosen();
  const fits = picked.length <= MAX_SHARE;
  if (fits) picked.forEach((m) => void prepare(m).catch(() => {}));
  return [
    {
      label: "Share",
      disabled: !fits,
      onSelect: () => void shareFiles(picked).then((shared) => shared && keep([])),
    },
  ];
}

/** Saves a video as an animated GIF. */
export const downloadGif = (m: StoreMedia) =>
  save(api.url("GET /api/media/{id}/gif", { params: { id: String(m.id) } }), `${m.title}.gif`);

/** Opens the share sheet with one item's file, fetched now (the viewer has usually loaded it); none where files can't be shared. */
export function shareOne(m: StoreMedia) {
  if (!canShareFiles()) return;
  void prepare(m).catch(() => {});
  return () => void shareFiles([m]);
}

/** Copy's rows: Details, Link and Prompt, then Revoke Links while the item has a link. */
export function copyActions() {
  const me = useMe();
  const copied = (what: string, text: string | Promise<string>) =>
    void Promise.resolve(text)
      .then((t) => copy(t))
      .catch(() => toast.error(`Couldn't copy the ${what.toLowerCase()}.`));
  return (m: StoreMedia): MenuItem[] => {
    const shares = hasPlugin(me, "shares");
    return [
      { label: "Details", onSelect: () => copied("Details", details(m)) },
      ...(shares ? [{ label: "Link", onSelect: () => copied("Link", shareLink(m.id)) }] : []),
      { label: "Prompt", disabled: !m.prompt, onSelect: () => copied("Prompt", m.prompt) },
      ...(shares && hasLinks(m.id)
        ? [
            {
              divider: true,
              label: "Revoke Links",
              onSelect: () =>
                void revokeShares(m.id).then(
                  () => toast.success("Links revoked."),
                  () => toast.error("Couldn't revoke the links."),
                ),
            },
          ]
        : []),
    ];
  };
}
