// Share ▾ and Download: links to a public page, copies, the native share sheet and files.
import { toast } from "solid-sonner";
import { api } from "studio-web/client";
import type { StoreMedia } from "studio-web/types";

import { fileUrl, paramsOf } from "../../api/media";
import { copy } from "../../lib/clipboard";
import { duration } from "../../lib/format";
import { shareLink } from "../../queries/media";
import type { MenuItem } from "../../ui/menu";

/** Saves a file under its own name. */
export function save(url: string, name: string) {
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
}
/** An item's download is its upscale when it has one. */
const fileOf = (m: StoreMedia) => fileUrl({ id: m.upscaleId || m.id });
export const download = (m: StoreMedia) =>
  save(fileOf(m), m.fileName || `${m.title}.${m.kind === "video" ? "mp4" : "webp"}`);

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
export function details(m: StoreMedia) {
  const p = paramsOf(m);
  return [
    m.title,
    m.prompt,
    p.negativePrompt && `Negative: ${p.negativePrompt}`,
    [
      m.model,
      p.steps && `${p.steps} steps`,
      p.guidance && `guidance ${p.guidance}`,
      p.sampler,
      p.seed && `seed ${p.seed}`,
      `${m.width}×${m.height}`,
      m.duration ? duration(m.duration) : "",
    ]
      .filter(Boolean)
      .join(" · "),
  ]
    .filter(Boolean)
    .join("\n");
}

/** The phone share sheet with the file itself, or a download where sharing files isn't possible. */
async function shareFile(m: StoreMedia) {
  try {
    const blob = await (await fetch(fileOf(m))).blob();
    const file = new File([blob], m.fileName || m.title, { type: m.mime });
    if (navigator.canShare?.({ files: [file] }))
      return await navigator.share({ files: [file], title: m.title });
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
  }
  download(m);
}

export function shareActions() {
  const copied = (what: string, text: string | Promise<string>) =>
    void Promise.resolve(text)
      .then((t) => copy(t))
      .then(
        () => toast(`${what} Copied`),
        () => toast.error(`Couldn't copy the ${what.toLowerCase()}.`),
      );
  const menu = (m: StoreMedia): MenuItem[] => [
    { label: "Copy Link", onSelect: () => copied("Link", shareLink(m.id)) },
    { label: "Copy Prompt", disabled: !m.prompt, onSelect: () => copied("Prompt", m.prompt) },
    { label: "Copy Details", onSelect: () => copied("Details", details(m)) },
    { divider: true, label: "Share…", onSelect: () => void shareFile(m) },
    { label: "Download", onSelect: () => download(m) },
    ...(m.kind === "video"
      ? [
          {
            label: "Download GIF",
            onSelect: () =>
              save(
                api.url("GET /api/media/{id}/gif", { params: { id: String(m.id) } }),
                `${m.title}.gif`,
              ),
          },
        ]
      : []),
  ];
  return { menu, download };
}
