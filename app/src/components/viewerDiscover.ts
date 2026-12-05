// The viewer's Discover menu: written variations of an item or its set, Taste's Similar, Save
// Person; and Save as Preset, which Recreate offers.
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { api, queries } from "studio-web";
import type { JSONValue } from "studio-web/types";

import { savePreset as save, useAccess } from "@/data/compose";
import type { MediaItem } from "@/data/media";
import { useViewerWrites } from "@/data/viewer";
import { viewerParams } from "@/data/viewerFilter";
import { notify, prompt, tap } from "@/ui/feedback";
import type { Action } from "@/ui/types";

const settingsOf = (item: MediaItem) =>
  item.params && typeof item.params === "object" && !Array.isArray(item.params)
    ? (item.params as Record<string, JSONValue>)
    : {};

export function useDiscover(writer: string | undefined, onQueued?: () => void) {
  const access = useAccess();
  const taste = useQuery(queries.me()).data?.enabledPlugins?.includes("taste") ?? false;
  const writes = useViewerWrites();
  const queued = () => {
    onQueued?.();
    router.navigate("/create");
  };
  const more = (item: MediaItem, scope: "image" | "set") => {
    if (!writer) return;
    tap();
    writes.more.mutate({ count: 2, id: item.id, model: writer, scope }, { onSuccess: queued });
  };

  /** Opens the viewer on the items Taste finds most like this one. */
  const similar = async (item: MediaItem) => {
    const query = { limit: "1", similar: String(item.id) };
    const found = await api.request("GET /api/media", { query }).catch((error: Error) => {
      notify(error.message, "warning");
      return undefined;
    });
    const first = found?.items?.[0];
    if (!first) return notify("Nothing similar yet.", "warning");
    router.push({
      params: viewerParams(first.id, { similar: String(item.id) }),
      pathname: "/viewer/[id]",
    });
  };

  const savePerson = async (item: MediaItem) => {
    const name = await prompt({ confirm: "Save", placeholder: "Name", title: "Save Person" });
    if (name) writes.savePerson.mutate({ item, name }, { onSuccess: () => notify("Person saved") });
  };

  const savePreset = async (item: MediaItem) => {
    const name = await prompt({
      confirm: "Save",
      title: "Save as Preset",
      value: `${item.model} Preset`,
    });
    if (!name) return;
    await save(name, item.model, settingsOf(item)).then(
      () => notify("Preset saved"),
      (error: Error) => notify(error.message, "warning"),
    );
  };

  const menu = (item: MediaItem): Action | undefined => {
    const choices: Action[] = [
      ...(writer && access.assistant
        ? [
            { key: "more", onPress: () => more(item, "image"), title: "More Like This" },
            ...(item.setId
              ? [{ key: "more-set", onPress: () => more(item, "set"), title: "More Like This Set" }]
              : []),
          ]
        : []),
      ...(taste ? [{ key: "similar", onPress: () => void similar(item), title: "Similar" }] : []),
      ...(access.characters && item.kind === "image"
        ? [{ key: "person", onPress: () => void savePerson(item), title: "Save Person…" }]
        : []),
    ];
    return choices.length
      ? {
          icon: "gallery",
          key: "discover",
          menu: choices,
          onPress: () => undefined,
          title: "Discover",
        }
      : undefined;
  };

  return { menu, savePreset };
}
