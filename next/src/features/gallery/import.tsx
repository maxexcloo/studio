import type { JSX } from "@solidjs/web";
import { toast } from "solid-sonner";
import { api } from "studio-web/client";

import { useImportUrl, useUpload } from "../../queries/media";
import { hasPlugin, useMe } from "../../queries/settings";
import { Menu } from "../../ui/menu";
import { openBrowser } from "../browse/open";
import { noop } from "./actions";
import { askText, confirmAction } from "./dialogs";
import { save } from "./share";
import { choices, choose, filterOf, setTransient, transient, type Kind } from "./state";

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

/** Import & Export: outside sources, the clipboard, a URL, files and folders, and a ZIP of every match. */
export function ImportMenu(props: { kind: Kind; trigger: (p: object) => JSX.Element }) {
  const imports = useImport(() => props.kind);
  const me = useMe();
  const pick = (folder: boolean) => {
    const input = Object.assign(document.createElement("input"), {
      type: "file",
      multiple: true,
      accept: "image/*,video/*",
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
      body: "Studio streams a ZIP of every item that matches the current view and filters.",
      run: () =>
        save(
          api.url("GET /api/gallery/export", {
            query: filterOf(props.kind, choices(props.kind), transient(props.kind)),
          }),
          "studio-export.zip",
        ),
    });
  return (
    <Menu
      label="Import & Export"
      trigger={props.trigger}
      items={[
        ...(hasPlugin(me, "civitai")
          ? [{ section: "Import", label: "Civitai…", onSelect: () => openBrowser("civitai") }]
          : []),
        ...(hasPlugin(me, "reddit")
          ? [
              {
                section: hasPlugin(me, "civitai") ? undefined : "Import",
                label: "Reddit…",
                onSelect: () => openBrowser("reddit"),
              },
            ]
          : []),
        { label: "From Clipboard", onSelect: () => void clipboard() },
        {
          label: "From URL…",
          onSelect: () =>
            askText({
              title: "Import From URL",
              label: "URL",
              action: "Import",
              placeholder: "https://",
              run: imports.url,
            }),
        },
        { label: "Upload Files…", onSelect: () => pick(false) },
        { label: "Upload Folder…", onSelect: () => pick(true) },
        { divider: true, label: "Export Gallery…", onSelect: exportAll },
      ]}
    />
  );
}
