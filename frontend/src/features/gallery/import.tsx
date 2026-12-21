import type { JSX } from "@solidjs/web";
import { ClipboardPaste, Download, FileUp, FolderUp, Link } from "lucide";

import { api } from "../../api/client";
import { useImportUrl, useUpload } from "../../queries/media";
import { askText, confirmAction } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { useBrowseItems } from "../browse/entries";
import { noop } from "./actions";
import { listFilter } from "./filters";
import { save } from "./share";
import { choose, setTransient, type Kind } from "./state";

/** Uploads files and folders; only failures are reported, and the gallery moves to Uploads. */
export function useImport(kind: () => Kind) {
  const upload = useUpload(),
    fromUrl = useImportUrl();
  const done = (failed: string[]) => {
    if (failed.length)
      toast.error(
        `${failed.length === 1 ? failed[0] : `${failed.length} files`} couldn't be imported.`,
      );
    setTransient(kind(), {});
    choose(kind(), { view: "uploads" });
  };
  const files = (list: File[]) => {
    if (!list.length) return;
    void upload
      .mutate(list)
      .then((results) => done((results ?? []).filter((r) => r.error).map((r) => r.name)), noop);
  };
  return { files, url: (url: string) => void fromUrl.mutate(url).then(() => done([]), noop) };
}

/** Every file in a drop, walking into dropped folders. */
export async function droppedFiles(data: DataTransfer) {
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry | null): Promise<void> => {
    if (!entry) return;
    if (entry.isFile)
      return void out.push(
        await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej)),
      );
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const entries = await new Promise<FileSystemEntry[]>((res, rej) =>
      reader.readEntries(res, rej),
    );
    await Promise.all(entries.map(walk));
  };
  await Promise.all([...data.items].map((i) => walk(i.webkitGetAsEntry())));
  return out;
}

/** Import & Export: the outside browsers, the clipboard, a URL, files and folders, and a ZIP of every match. */
export function ImportMenu(props: { kind: Kind; trigger: (p: object) => JSX.Element }) {
  const imports = useImport(() => props.kind);
  const browse = useBrowseItems();
  const pick = (folder: boolean) => {
    const input = Object.assign(document.createElement("input"), {
      type: "file",
      multiple: true,
      accept: "image/*,video/*,audio/*",
    });
    if (folder) input.webkitdirectory = true;
    input.onchange = () => imports.files([...(input.files ?? [])]);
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
  const exportAll = () =>
    confirmAction({
      title: "Export Gallery",
      action: "Export",
      body: "Download a ZIP of every item matching the current view and filters.",
      run: () =>
        save(
          api.url("GET /api/gallery/export", {
            query: listFilter(props.kind),
          }),
          "studio-export.zip",
        ),
    });
  return (
    <Menu
      label="Import & Export"
      trigger={props.trigger}
      items={[
        ...browse(),
        {
          section: "Import",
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
        { label: "Upload Folder…", icon: <Icon of={FolderUp} />, onSelect: () => pick(true) },
        {
          section: "Export",
          label: "Export Gallery",
          icon: <Icon of={Download} />,
          onSelect: exportAll,
        },
      ]}
    />
  );
}
