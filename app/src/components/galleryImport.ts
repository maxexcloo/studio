// Gallery's Import menu: files from the device's photo library, or media at a URL. The picker
// loads when first used.
import { importFiles, importUrl, nameOf } from "@/data/gallery";
import { notify, prompt } from "@/ui/feedback";
import type { MenuProps } from "@/ui/types";

async function pickImport() {
  const picked = await (
    await import("expo-image-picker")
  ).launchImageLibraryAsync({
    allowsMultipleSelection: true,
    mediaTypes: ["images", "videos"],
  });
  if (!picked.assets?.length) return;
  const failed = await importFiles(picked.assets).catch(() => picked.assets.map(nameOf));
  if (failed.length) notify(`Could not import ${failed.join(", ")}`, "warning");
}

async function promptImportUrl() {
  const url = await prompt({
    confirm: "Import",
    placeholder: "https://",
    title: "Import from URL",
  });
  if (url) await importUrl(url).catch((error: Error) => notify(error.message, "warning"));
}

export const importMenu: MenuProps = {
  actions: [
    { icon: "upload", key: "device", onPress: () => void pickImport(), title: "From Device" },
    { icon: "import", key: "url", onPress: () => void promptImportUrl(), title: "From URL" },
  ],
  icon: "import",
  label: "Import",
};
