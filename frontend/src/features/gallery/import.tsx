import type { JSX } from "@solidjs/web";
import { useMutation } from "@tanstack/solid-query";
import { ClipboardPaste, FileUp, FolderUp, Link } from "lucide";

import { api } from "../../api/client";
import { sourceOf, useBrowseItems } from "../../app/browse/browse-entries";
import { openLink } from "../../app/browse/browsing";
import { hasView } from "../../app/gallery/gallery-link";
import { choose, setTransient, type Kind } from "../../app/gallery/gallery-state";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { noop } from "../../queries/client/client";
import { useUpload } from "../../queries/media/media";
import { askText } from "../../ui/dialogs/dialogs";
import { Icon } from "../../ui/marks/icon";
import { Menu } from "../../ui/menus/menu";
import { toast } from "../../ui/notices/toast";
import { sendEach } from "./send-each";

const isMedia = (f: File) => /^(image|video|audio)\//.test(f.type);

/** Uploads files one request each, so any number import; only failures are reported, and the gallery moves to Uploads or Imported. */
export function useImport(kind: () => Kind) {
  const upload = useUpload(true),
    fromUrl = useImportUrl(),
    me = useMe();
  const show = () => {
    setTransient(kind(), {});
    choose(kind(), {
      view: hasView("uploads", kind(), (id) => hasPlugin(me, id)) ? "uploads" : "imported",
    });
  };
  const files = async (list: File[]) => {
    if (!list.length) return;
    const { sent, problem } = await sendEach(
      list,
      async (file) => (await upload.mutate([file]))?.[0]?.error,
      () =>
        api.request("GET /api/me").then(
          () => true,
          () => false,
        ),
    );
    // Longer than other errors, as it names a file to look for.
    if (problem) toast.error(problem, { duration: 10_000 });
    if (sent) show();
  };
  const url = (url: string) => {
    // A link to a Reddit or Civitai page isn't a file: it opens there, where its media imports.
    const source = sourceOf(url);
    if (source && hasPlugin(me, source)) return openLink(source, url);
    void fromUrl.mutate(url).then(show, noop);
  };
  return { files: (list: File[]) => void files(list), url };
}

/** Every file in a drop, walking into dropped folders, of which only the media is kept. */
export async function droppedFiles(data: DataTransfer) {
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry | null, inFolder = false): Promise<void> => {
    if (!entry) return;
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) =>
        (entry as FileSystemFileEntry).file(res, rej),
      );
      if (!inFolder || isMedia(file)) out.push(file);
      return;
    }
    // A folder's entries arrive in batches until an empty one.
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const entries = await new Promise<FileSystemEntry[]>((res, rej) =>
        reader.readEntries(res, rej),
      );
      if (!entries.length) break;
      await Promise.all(entries.map((e) => walk(e, true)));
    }
  };
  await Promise.all([...data.items].map((i) => walk(i.webkitGetAsEntry())));
  return out;
}

/** Import: the outside browsers, the clipboard, a URL, files and folders. */
export function ImportMenu(props: { kind: Kind; trigger: (p: object) => JSX.Element }) {
  const imports = useImport(() => props.kind);
  const browseItems = useBrowseItems();
  const browse = () => (props.kind === "audio" ? [] : browseItems());
  const pick = (folder: boolean) => {
    const input = Object.assign(document.createElement("input"), {
      type: "file",
      multiple: true,
      accept: "image/*,video/*,audio/*",
    });
    if (folder) input.webkitdirectory = true;
    // A folder holds whatever it holds; only its media is sent.
    input.onchange = () =>
      imports.files([...(input.files ?? [])].filter((f) => !folder || isMedia(f)));
    input.click();
  };
  const clipboard = async () => {
    try {
      const items = await navigator.clipboard.read();
      const files = await Promise.all(
        items.flatMap((item) =>
          item.types
            .filter((t) => t.startsWith("image/"))
            .map(
              async (t) =>
                new File([await item.getType(t)], `Pasted.${t.split("/")[1]}`, { type: t }),
            ),
        ),
      );
      if (files.length) return imports.files(files);
      const text = await navigator.clipboard.readText();
      if (/^https?:\/\//.test(text.trim())) return imports.url(text.trim());
      toast("The clipboard has no image or link.");
    } catch {
      toast.error("Studio can't read the clipboard here.");
    }
  };
  return (
    <Menu
      label="Import"
      trigger={props.trigger}
      items={[
        ...browse(),
        {
          // Named only to part it from Browse: alone, the menu's own name says it.
          section: browse().length ? "Import" : undefined,
          label: "From Clipboard",
          icon: <Icon of={ClipboardPaste} />,
          onSelect: () => void clipboard(),
        },
        {
          label: "From URL…",
          icon: <Icon of={Link} />,
          onSelect: () =>
            askText({
              title: "Import From URL",
              label: "URL",
              action: "Import",
              placeholder: "https://",
              run: imports.url,
            }),
        },
        {
          divider: true,
          label: "Upload Files…",
          icon: <Icon of={FileUp} />,
          onSelect: () => pick(false),
        },
        {
          label: "Upload Folder…",
          icon: <Icon of={FolderUp} />,
          onSelect: () => pick(true),
        },
      ]}
    />
  );
}

const useImportUrl = () =>
  useMutation(() => ({
    mutationFn: (url: string) => api.request("POST /api/media/import/url", { body: { url } }),
  }));
