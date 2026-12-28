import { BookmarkMinus, BookmarkPlus, ExternalLink, UserCheck, UserPlus } from "lucide";

import { api } from "../../api/client";
import type { CivitaiPlaceList } from "../../api/types.gen";
import { civitaiKeys, type CivitaiSavedPlace } from "../../data/plugins/civitai/queries";
import { useCivitaiPlaces } from "../../queries/civitai";
import { queryClient, ready } from "../../queries/client";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { view } from "./civitai-options";

/** What can be saved: a creator, which is to follow them, a model or a search. */
type Kind = "creator" | "model" | "search";

const holds = (all: CivitaiSavedPlace[] | null | undefined, kind: Kind, key: string) =>
  !!all?.some((p) => p.kind === kind && p.key.toLowerCase() === key.toLowerCase());
/** Whether something is saved, as last read: a menu asks as it opens. */
export const isSaved = (kind: Kind, key: string) =>
  holds(queryClient.getQueryData<CivitaiPlaceList>(civitaiKeys.places)?.items, kind, key);

const FAILED = {
  creator: "Couldn't change who you follow.",
  model: "Couldn't change your saved models.",
  search: "Couldn't change your saved searches.",
};
const change = (kind: Kind, asked: Promise<CivitaiPlaceList>) =>
  void asked.then(
    (r) => void queryClient.setQueryData(civitaiKeys.places, r),
    () => void toast.error(FAILED[kind]),
  );
/** Saves a creator, model or search, or renames a saved search. */
export const save = (kind: Kind, key: string, name = "") =>
  change(
    kind,
    api.request("PUT /api/plugins/civitai/places/{kind}/{key}", {
      params: { kind, key },
      body: { name },
    }),
  );
export const unsave = (kind: Kind, key: string) =>
  change(
    kind,
    api.request("DELETE /api/plugins/civitai/places/{kind}/{key}", { params: { kind, key } }),
  );
/** Follows a creator or saves a model, or stops. */
export const toggleSaved = (kind: Kind, key: string, name?: string) =>
  isSaved(kind, key) ? unsave(kind, key) : save(kind, key, name);

/** The creators the account follows and the models and searches it saved, which Studio keeps itself. */
export function useSavedPlaces() {
  const places = useCivitaiPlaces();
  const of = (kind: Kind) => (ready(places) ?? []).filter((p) => p.kind === kind);
  return {
    creators: () => of("creator").map((p) => p.key),
    models: () => of("model"),
    searches: () => of("search"),
    // Read with the list, so what shows it follows a change.
    has: (kind: Kind, key: string) => holds(ready(places), kind, key),
  };
}
export type SavedPlaces = ReturnType<typeof useSavedPlaces>;

const site = (href: string): MenuItem => ({
  label: "Open on Civitai",
  divider: true,
  icon: <Icon of={ExternalLink} />,
  href,
  onSelect: () => void window.open(href, "_blank", "noopener,noreferrer"),
});

/** Follow for the creator, or Save Model for the model, whose listing is on screen. */
export function saveAction(places: SavedPlaces): MenuItem[] {
  const { creator, model } = view;
  if (view.saved || view.following) return [];
  if (model) {
    const key = String(model.id);
    const saved = places.has("model", key);
    return [
      {
        label: saved ? "Unsave Model" : "Save Model",
        icon: <Icon of={saved ? BookmarkMinus : BookmarkPlus} />,
        onSelect: () => toggleSaved("model", key, model.name),
      },
      site(`https://civitai.com/models/${key}`),
    ];
  }
  if (!creator) return [];
  const followed = places.has("creator", creator);
  return [
    {
      label: followed ? "Unfollow" : "Follow",
      icon: <Icon of={followed ? UserCheck : UserPlus} />,
      onSelect: () => toggleSaved("creator", creator),
    },
    site(`https://civitai.com/user/${encodeURIComponent(creator)}`),
  ];
}
