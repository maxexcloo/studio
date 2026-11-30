import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { animationModifierIds } from "../../../../shared/animate";
import type { Appearance } from "../../../../shared/appearance";
import type { TasteArea, TasteAreaSetting } from "../../../../shared/taste";
import { api } from "../../api";
import { accountQuery, useAccount } from "../auth/AccountGate";
import { useRememberedKey } from "../auth/useRemembered";
import { galleryKey } from "../gallery/queries";
import type { SavedGalleryView } from "../gallery/SavedViews";
import { modelsQuery } from "../generation/GenerationProvider";

/** Which unfinished work the gallery shows: none, work in progress, or queued work too. */
export type GalleryWorkPreference = "none" | "running" | "queued";
/**
 * The account's own preferences (backend/account-preferences.js); where work runs and how it
 * starts are Studio's (Settings › Where Work Runs).
 */
export interface Preferences {
  loras: boolean;
  tileCaptions: boolean;
  uncensoredModels: boolean;
  usageStatistics: boolean;
  /** Which unfinished work the gallery shows; unsaved, none. */
  galleryWork?: GalleryWorkPreference;
  /** The Animate modifiers checked in action menus and available for a Dream animation. */
  animateModifiers?: string[];
  /** The header's Appearance settings; unsaved, the browser's. */
  appearance?: Partial<Appearance>;
  /** The gallery's saved views, in the order saved. */
  galleryViews?: SavedGalleryView[];
  /** Enabled (Settings › Taste); unsaved areas take `tasteAreasOf`'s defaults. */
  tasteAreas?: Partial<Record<TasteArea, Partial<TasteAreaSetting>>>;
}
interface PreferencesStatus {
  preferences: Preferences;
  /** The preferences the account has saved itself. */
  saved: (keyof Preferences)[];
  /** What the account's role or group grants, which it may turn off for itself. */
  grants: Pick<Preferences, "loras" | "uncensoredModels">;
}
export const preferencesQuery = queryOptions({
  queryKey: ["preferences"],
  queryFn: () => api<PreferencesStatus>("/api/preferences"),
});

/**
 * Saves preferences at once; a failure refetches the saved ones and reports through the default
 * notification, or `inlineError` where a dialog shows it.
 */
export function useSavePreferences(previousGalleryViews?: SavedGalleryView[], inlineError = false) {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError },
    mutationFn: (patch: Partial<Preferences> & { initialAnimateModifiers?: string[] }) =>
      api<PreferencesStatus>("/api/preferences", {
        method: "PATCH",
        body: JSON.stringify(previousGalleryViews ? { ...patch, previousGalleryViews } : patch),
      }),
    onMutate: ({ initialAnimateModifiers: _initial, ...patch }) =>
      client.setQueryData(
        preferencesQuery.queryKey,
        (status) => status && { ...status, preferences: { ...status.preferences, ...patch } },
      ),
    onSuccess: (status, patch) => {
      client.setQueryData(preferencesQuery.queryKey, status);
      // Model choices change what the account may use everywhere.
      if ("loras" in patch || "uncensoredModels" in patch)
        for (const queryKey of [accountQuery.queryKey, modelsQuery.queryKey])
          void client.invalidateQueries({ queryKey });
      // Uncensored Models decides whether suggestions may be worded explicitly.
      if ("uncensoredModels" in patch || "tasteAreas" in patch)
        void client.invalidateQueries({ queryKey: ["suggestions"] });
      // The gallery shows the unfinished work the account chose.
      if ("galleryWork" in patch) void client.invalidateQueries({ queryKey: galleryKey });
    },
    onError: () => client.invalidateQueries({ queryKey: preferencesQuery.queryKey }),
  });
}

/** Carry the browser's old Animate selection once, without overwriting an account choice. */
export function useCarryAnimateModifiers() {
  const account = useAccount().data;
  const signedIn = !!account && (account.mode !== "multi-user" || !!account.signedIn);
  const { data } = useQuery({ ...preferencesQuery, enabled: signedIn });
  const key = useRememberedKey("animate-modifiers");
  const { mutate } = useSavePreferences();
  const attempted = useRef("");
  useEffect(() => {
    if (!signedIn || !data) return;
    const saved = localStorage.getItem(key);
    if (saved === null) return;
    if (data.preferences.animateModifiers !== undefined) {
      localStorage.removeItem(key);
      return;
    }
    if (attempted.current === key) return;
    attempted.current = key;
    try {
      const selection: unknown = JSON.parse(saved);
      if (Array.isArray(selection)) {
        mutate({ initialAnimateModifiers: animationModifierIds(selection) });
        return;
      }
    } catch {}
    localStorage.removeItem(key);
  }, [data, key, mutate, signedIn]);
}

/** Phone captions stay hidden unless the account's Tile Captions preference is on. */
export function useTileCaptions() {
  const preferences = useQuery(preferencesQuery);
  const save = useSavePreferences();
  return [
    preferences.data?.preferences.tileCaptions ?? false,
    (tileCaptions: boolean) => save.mutate({ tileCaptions }),
  ] as const;
}

/** The account's Appearance and its saver, once someone is signed in (single-user mode always is). */
export function useAppearancePreference() {
  const account = useAccount().data;
  const signedIn = !!account && (account.mode !== "multi-user" || !!account.signedIn);
  const preferences = useQuery({ ...preferencesQuery, enabled: signedIn });
  const save = useSavePreferences();
  return {
    saved: preferences.data?.preferences.appearance,
    save: preferences.data ? (appearance: Appearance) => save.mutate({ appearance }) : undefined,
  };
}
