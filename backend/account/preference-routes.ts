import { usageStatisticsSetting } from "../../shared/usage-statistics.ts";
import { directRoute } from "../domain/direct-route.ts";
import { flagEnabled } from "../runtime/deployment-settings.ts";
import { personalFeatures } from "./account-policy.ts";
import {
  accountPreferences,
  saveAccountPreferences,
  savedPreferenceKeys,
} from "./account-preferences.ts";
import { groupGrants } from "./account-store.ts";

/**
 * Settings › Preferences: the caller's own preferences, and which personal features (LoRAs,
 * Uncensored Models) its role or group grants, which it may turn off for itself.
 */
export function registerPreferenceRoutes(app: object) {
  const show = (ownerId: string) => ({
    preferences: accountPreferences(ownerId),
    collectUsageStatistics: flagEnabled(usageStatisticsSetting),
    saved: savedPreferenceKeys(ownerId),
    grants:
      (ownerId && groupGrants(ownerId)) ||
      Object.fromEntries(personalFeatures.map((feature) => [feature, false])),
  });
  const refuse = (status: number, error: string) => ({ status, payload: { error } });
  directRoute(app, "GET", "/api/preferences", (account) => ({
    status: 200,
    payload: show(account?.userId || ""),
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  }));
  directRoute(app, "PATCH", "/api/preferences", (account, { body }) => {
    const ownerId = account?.userId || "";
    const { grants, preferences } = show(ownerId);
    const {
      previousCivitaiBookmarks,
      previousGalleryViews,
      previousRedlibFeeds,
      ...patch
    }: Record<string, unknown> = body || {};
    // Lists saved whole refuse a save made from an older copy than the one stored.
    for (const [key, previous, error] of [
      [
        "civitaiBookmarks",
        previousCivitaiBookmarks,
        "Civitai bookmarks changed in another window. Try again with the current list.",
      ],
      [
        "galleryViews",
        previousGalleryViews,
        "Saved views changed in another window. Reopen the view menu and try again.",
      ],
      [
        "redlibFeeds",
        previousRedlibFeeds,
        "Redlib feeds changed in another window. Try again with the current list.",
      ],
    ] as const)
      if (
        patch[key] !== undefined &&
        JSON.stringify(previous) !== JSON.stringify(preferences[key] || [])
      )
        return refuse(409, error);
    for (const feature of personalFeatures)
      if (patch[feature] !== undefined && !grants[feature])
        return refuse(400, "Your group doesn't grant that, so there is nothing to turn off.");
    try {
      saveAccountPreferences(ownerId, patch);
    } catch (error) {
      return refuse(400, (error as Error).message);
    }
    return { status: 200, payload: show(ownerId) };
  });
}
