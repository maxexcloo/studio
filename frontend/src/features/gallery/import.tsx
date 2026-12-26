import type { JSX } from "@solidjs/web";
import { ClipboardPaste, FileUp, FolderUp, Link } from "lucide";

import { noop } from "../../queries/client";
import { useImportUrl, useUpload } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { useBrowseItems } from "../browse/entries";
import { openLink } from "../browse/open";
import { civitaiLink } from "../civitai/civitai-link";
import { hasView } from "./link";
import { choose, setTransient, type Kind } from "./state";

const isMedia = (f: File) => /^(image|video|audio)\//.test(f.type);

/** Uploads files one request each, so any number import; only failures are reported, and the gallery moves to Uploads or Imported. */
export function useImport(kind: () => Kind) {
  const upload = useUpload(true),
    fromUrl = useImportUrl(),
    me = useMe();
  const done = (failed: string[]) => {
    if (failed.length)
      toast.error(
        failed.length === 1 ? failed[0]! : `${failed.length} files couldn't be imported.`,
      );
    setTransient(kind(), {});
    choose(kind(), {
      view: hasView("uploads", kind(), (id) => hasPlugin(me, id)) ? "uploads" : "imported",
    });
  };
  const files = async (list: File[]) => {
    if (!list.length) return;
    const failed: string[] = [];
    for (const file of list) {
      try {
        const results = await upload.mutate([file]);
        if (results?.[0]?.error) failed.push(`${file.name}: ${results[0].error}`);
      } catch {
        // The request itself failed, which the default notification reports; the rest would too.
        return;
      }
    }
    done(failed);
  };
  const url = (url: string) => {
    // A link to a Reddit or Civitai page isn't a file: it opens there, where its media imports.
    const source = /^https?:\/\/(?:(?:[\w-]+\.)?reddit\.com|redd\.it)\//i.test(url)
      ? "reddit"
      : civitaiLink(url) && "civitai";
    if (source && hasPlugin(me, source)) return openLink(source, url);
    void fromUrl.mutate(url).then(() => done([]), noop);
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
