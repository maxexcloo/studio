import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  type ActionSettings,
  actionSettingDefaults,
  validActionSetting,
} from "../../../../shared/action-settings";
import { animationModifierIds } from "../../../../shared/animate";
import type { Appearance } from "../../../../shared/appearance";
import type { RedlibFeed } from "../../../../shared/redlib";
import type { TasteArea, TasteAreaSetting } from "../../../../shared/taste";
import { api } from "../../api";
import { accountQuery, useAccount } from "../auth/AccountGate";
import { rememberedKey } from "../auth/useRemembered";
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
  /** Which unfinished work the gallery shows; unsaved, none. */
  galleryWork?: GalleryWorkPreference;
  /** Per-account settings from the settled controls in media action menus. */
  actionSettings?: Partial<ActionSettings>;
  /** The Animate modifiers checked in action menus and available for a Dream animation. */
  animateModifiers?: string[];
  /** The header's Appearance settings; unsaved, the browser's. */
  appearance?: Partial<Appearance>;
  /** The gallery's saved views, in the order saved. */
  galleryViews?: SavedGalleryView[];
  redlibFeeds?: RedlibFeed[];
  /** Enabled (Settings › Taste); unsaved areas take `tasteAreasOf`'s defaults. */
  tasteAreas?: Partial<Record<TasteArea, Partial<TasteAreaSetting>>>;
}
interface PreferencesStatus {
  preferences: Preferences;
  collectUsageStatistics: boolean;
  /** The preferences the account has saved itself. */
  saved: (keyof Preferences)[];
  /** What the account's role or group grants, which it may turn off for itself. */
  grants: Pick<Preferences, "loras" | "uncensoredModels">;
}
export const preferencesQuery = queryOptions({
  queryKey: ["preferences"],
  queryFn: () => api<PreferencesStatus>("/api/preferences"),
});

const saveKey = ["save-preferences"] as const;
type PreferencePatch = Partial<Preferences> & {
  initialActionSettings?: Partial<ActionSettings>;
  initialAnimateModifiers?: string[];
  previousRedlibFeeds?: RedlibFeed[];
};

/**
 * Saves preferences at once; a failure refetches the saved ones and reports through the default
 * notification, or `inlineError` where a dialog shows it.
 */
export function useSavePreferences(previousGalleryViews?: SavedGalleryView[], inlineError = false) {
  const client = useQueryClient();
  const owner = useAccount().data?.account?.id;
  const sameAccount = () => client.getQueryData(accountQuery.queryKey)?.account?.id === owner;
  return useMutation({
    mutationKey: saveKey,
    scope: { id: `preferences:${owner ?? ""}` },
    meta: { inlineError },
    mutationFn: (patch: PreferencePatch) => {
      if (!sameAccount()) throw new DOMException("The account changed.", "AbortError");
      return api<PreferencesStatus>("/api/preferences", {
        method: "PATCH",
        body: JSON.stringify(previousGalleryViews ? { ...patch, previousGalleryViews } : patch),
      });
    },
    onMutate: ({
      initialActionSettings: _actions,
      initialAnimateModifiers: _modifiers,
      previousRedlibFeeds: _feeds,
      ...patch
    }) =>
      client.setQueryData(
        preferencesQuery.queryKey,
        (status) =>
          status && {
            ...status,
            preferences: {
              ...status.preferences,
              ...patch,
              ...(patch.actionSettings && {
                actionSettings: { ...status.preferences.actionSettings, ...patch.actionSettings },
              }),
            },
          },
      ),
    onSuccess: (status, patch) => {
      if (!sameAccount()) return;
      client.setQueryData(preferencesQuery.queryKey, (current) => {
        if (client.isMutating({ mutationKey: saveKey }) <= 1 || !current) return status;
        const { actionSettings, animateModifiers } = current.preferences;
        return {
          ...status,
          preferences: {
            ...status.preferences,
            ...(actionSettings && {
              actionSettings: { ...status.preferences.actionSettings, ...actionSettings },
            }),
            ...(animateModifiers && { animateModifiers }),
          },
        };
      });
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
    onError: () => {
      if (sameAccount() && client.isMutating({ mutationKey: saveKey }) <= 1)
        return client.invalidateQueries({ queryKey: preferencesQuery.queryKey });
    },
  });
}

/** The action's current setting, shared across every surface and device for the account. */
export function useActionSetting<K extends keyof ActionSettings>(name: K) {
  const settings = useQuery(preferencesQuery).data?.preferences.actionSettings;
  const { mutate } = useSavePreferences();
  return [
    settings && Object.hasOwn(settings, name)
      ? (settings[name] as ActionSettings[K])
      : actionSettingDefaults[name],
    (value: ActionSettings[K]) => mutate({ actionSettings: { [name]: value } }),
  ] as const;
}

/** Read earlier device choices once, using the account's settings wherever it already has one. */
export function useCarryActionSettings() {
  const account = useAccount().data;
  const signedIn = !!account && (account.mode !== "multi-user" || !!account.signedIn);
  const { data } = useQuery({ ...preferencesQuery, enabled: signedIn });
  const { mutate } = useSavePreferences();
  const owner = account?.account?.id ?? "local";
  const attempted = useRef("");
  useEffect(() => {
    if (!signedIn || !data || attempted.current === owner) return;
    attempted.current = owner;
    const keys = new Set<string>();
    const read = (name: string): unknown => {
      const key = rememberedKey(name, owner);
      const value = localStorage.getItem(key);
      if (value === null) return;
      keys.add(key);
      try {
        return JSON.parse(value);
      } catch {
        return undefined;
      }
    };
    const engines = read("upscale-engine") as { image?: unknown; video?: unknown } | undefined;
    const modifiers = read("animate-modifiers");
    const initialActionSettings = Object.fromEntries(
      Object.keys(actionSettingDefaults).flatMap((name) => {
        const value =
          name === "upscale-engine-image"
            ? engines?.image
            : name === "upscale-engine-video"
              ? engines?.video
              : read(name);
        return !Object.hasOwn(data.preferences.actionSettings || {}, name) &&
          validActionSetting(name, value)
          ? [[name, value]]
          : [];
      }),
    );
    const initialAnimateModifiers =
      data.preferences.animateModifiers === undefined && Array.isArray(modifiers)
        ? animationModifierIds(modifiers)
        : undefined;
    const retire = () => keys.forEach((key) => localStorage.removeItem(key));
    if (Object.keys(initialActionSettings).length || initialAnimateModifiers)
      mutate({ initialActionSettings, initialAnimateModifiers }, { onSuccess: retire });
    else retire();
  }, [data, mutate, owner, signedIn]);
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
