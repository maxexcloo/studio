// Copy, Download and Share: copies, links to a public page, files and the native share sheet.
import { FileText, Image, Link, Link2Off, Share, TextQuote } from "lucide";
import { createSignal } from "solid-js";

import { api } from "../../api/client";
import { cleanFileUrl, fileUrl, shown } from "../../api/media";
import type { HttpapiMediaSelectionInput, StoreMedia } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { desktop } from "../../lib/viewport";
import { ready } from "../../queries/client";
import { fetchDetail, hasLinks, revokeShares, shareLink } from "../../queries/media";
import { modelName, useModels } from "../../queries/models";
import { hasPlugin, isAdmin, useMe } from "../../queries/settings";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { outputRows, plainModelName, settingRows, timingRows } from "../viewer/facts";

/** Saves a file under its own name. */
export function save(url: string, name: string) {
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
}
/** An item's download is its upscale when it has one. */
const fileOf = (m: StoreMedia) => fileUrl(shown(m));
/** That file without the prompt and settings written into it, for a share or a copy. */
const cleanOf = (m: StoreMedia) => cleanFileUrl(shown(m));
// A list's copy of an item lacks the name its original came with until the item's own read lands.
// An upscale keeps that name with its own type: a PNG, or an MP4 of a clip.
async function nameOf(m: StoreMedia) {
  const name =
    m.fileName ||
    (await fetchDetail(m.id).catch(() => undefined))?.fileName ||
    `${m.title}.${m.kind === "video" ? "mp4" : "webp"}`;
  return shown(m).id === m.id
    ? name
    : name.replace(/\.\w+$/, "") + (m.kind === "video" ? ".mp4" : ".png");
}
export const download = async (m: StoreMedia) => save(fileOf(m), await nameOf(m));

/**
 * One item downloads as itself; several, as a ZIP Studio streams, upscales in place. A selection
 * reaching past the loaded items is given as the bulk actions take it and saves as one archive;
 * IDs past what a request may name save a hundred an archive.
 */
export function downloadAll(
  list: StoreMedia[],
  chosen: HttpapiMediaSelectionInput = { ids: list.map((m) => m.id) },
) {
  const ids = chosen.ids ?? [];
  if (!chosen.query && ids.length === 1 && list[0]) return download(list[0]);
  const zip = (query: { ids?: string; query?: string; upTo?: string; except?: string }) =>
    save(
      api.url("GET /api/gallery/export", { query: { ...query, upscaled: "true" } }),
      "Studio Export.zip",
    );
  if (chosen.query)
    return zip({
      query: chosen.query,
      ...(chosen.upTo && { upTo: String(chosen.upTo) }),
      ...(chosen.except?.length && { except: chosen.except.join(",") }),
    });
  for (let i = 0; i < ids.length; i += MAX_SELECTION)
    zip({ ids: ids.slice(i, i + MAX_SELECTION).join(",") });
}
const MAX_SELECTION = 100;

/**
 * Every Details value as "Label: value" lines, empty ones left out. Models read by name; admins
 * also get the served model's ID and the quantisation, as Details shows them.
 */
function details(m: StoreMedia, models: Parameters<typeof modelName>[0], admin: boolean) {
  const p = m.settings;
  const served = p.served && p.served !== m.model ? p.served : undefined;
  const rows: [string, string | undefined][] = [
    ["Title", m.title],
    ["Prompt", m.prompt],
    ["Negative", p.negative],
    ["Caption", m.caption],
    ["Tags", m.tags?.join(", ")],
    ["Notes", m.notes],
    ["Model", admin ? m.modelName : plainModelName(m.modelName)],
    [
      "Ran On",
      served && (admin ? `${modelName(models, served)} (${served})` : modelName(models, served)),
    ],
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
    file = Promise.all([fetch(cleanOf(m)).then((r) => r.blob()), nameOf(m)]).then(
      ([blob, name]) => new File([blob], name, { type: blob.type || m.mime }),
    );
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

/** Share for a phone's overflow menu; nothing where files can't be shared. */
export function shareItem(chosen: () => StoreMedia[], keep: (ids: number[]) => void): MenuItem[] {
  if (!canShareFiles()) return [];
  const picked = chosen();
  const fits = picked.length <= MAX_SHARE;
  if (fits) picked.forEach((m) => void prepare(m).catch(() => {}));
  return [
    {
      label: "Share…",
      description: "Sends the file through your device's share sheet.",
      icon: <Icon of={Share} />,
      disabled: !fits,
      onSelect: () => void shareFiles(picked).then((shared) => shared && keep([])),
    },
  ];
}

/** The video whose GIF Studio is making, which takes seconds. */
export const [makingGif, setMakingGif] = createSignal<number>();

/** Saves a video as an animated GIF, fetched here so Download can show the work under way. */
export async function downloadGif(m: StoreMedia) {
  if (makingGif()) return;
  setMakingGif(m.id);
  try {
    const answer = await fetch(
      api.url("GET /api/media/{id}/gif", { params: { id: String(m.id) } }),
    );
    if (!answer.ok) throw new Error("Couldn't make the GIF.");
    const url = URL.createObjectURL(await answer.blob());
    save(url, `${m.title}.gif`);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    setMakingGif(undefined);
  }
}

/** Opens the share sheet with one item's file, fetched now (the viewer has usually loaded it); none where files can't be shared. */
export function shareOne(m: StoreMedia) {
  if (!canShareFiles()) return;
  void prepare(m).catch(() => {});
  return () => void shareFiles([m]);
}

/** The picture as a PNG, which every browser's clipboard takes. */
async function png(m: StoreMedia) {
  const blob = await (await fetch(cleanOf(m))).blob();
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  return canvas.convertToBlob({ type: "image/png" });
}

/** The copy rows (Copy Details, Copy Image, Copy Link, Copy Prompt) and, apart from them, Revoke Links while the item has a link. */
export function copyActions() {
  const me = useMe();
  const models = useModels();
  const copied = (what: string, text: string | Promise<string>) =>
    void Promise.resolve(text)
      .then((t) => copy(t))
      .catch(() => toast.error(`Couldn't copy the ${what.toLowerCase()}.`));
  return (
    m: StoreMedia,
  ): { copies: (MenuItem & { id: string })[]; revoke?: MenuItem & { id: string } } => {
    const shares = hasPlugin(me, "shares");
    const copies = [
      {
        id: "copy-details",
        label: "Copy Details",
        description: "Copies its prompt, model and settings as text.",
        icon: <Icon of={FileText} />,
        // The item's own read adds its file size and timing, which a list's copy lacks.
        onSelect: () =>
          copied(
            "Details",
            fetchDetail(m.id)
              .catch(() => undefined)
              .then((d) => details({ ...m, ...d }, ready(models), isAdmin(me))),
          ),
      },
      ...(m.kind === "image"
        ? [
            {
              id: "copy-image",
              label: "Copy Image",
              icon: <Icon of={Image} />,
              // The picture is handed over as a promise, as Safari takes a copy only within the tap.
              onSelect: () =>
                void navigator.clipboard
                  .write([new ClipboardItem({ "image/png": png(m) })])
                  .catch(() => toast.error("Couldn't copy the image.")),
            },
          ]
        : []),
      ...(shares
        ? [
            {
              id: "copy-link",
              label: "Copy Link",
              description: "Copies a public link anyone can open.",
              icon: <Icon of={Link} />,
              onSelect: () => copied("Link", shareLink(m.id)),
            },
          ]
        : []),
      {
        id: "copy-prompt",
        label: "Copy Prompt",
        icon: <Icon of={TextQuote} />,
        disabled: !m.prompt,
        onSelect: () => copied("Prompt", m.prompt),
      },
    ];
    return {
      copies,
      revoke:
        shares && hasLinks(m.id)
          ? {
              id: "revoke-links",
              label: "Revoke Links",
              description: "Stops its public links working.",
              icon: <Icon of={Link2Off} />,
              danger: true,
              onSelect: () =>
                void revokeShares(m.id).then(
                  () => toast.success("Links revoked."),
                  () => toast.error("Couldn't revoke the links."),
                ),
            }
          : undefined,
    };
  };
}
