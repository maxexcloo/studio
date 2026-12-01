import { usageStatisticsSetting } from "../shared/usage-statistics.ts";
import { personalFeatures } from "./account-policy.js";
import {
  accountPreferences,
  saveAccountPreferences,
  savedPreferenceKeys,
} from "./account-preferences.js";
import { groupGrants } from "./account-store.js";
import { flagEnabled } from "./deployment-settings.js";
import { directRoute } from "./domain/direct-route.ts";

/**
 * Settings › Preferences: the caller's own preferences, and which personal features (LoRAs,
 * Uncensored Models) its role or group grants, which it may turn off for itself.
 */
export function registerPreferenceRoutes(app) {
  const show = (ownerId) => ({
    preferences: accountPreferences(ownerId),
    collectUsageStatistics: flagEnabled(usageStatisticsSetting),
    saved: savedPreferenceKeys(ownerId),
    grants:
      (ownerId && groupGrants(ownerId)) ||
      Object.fromEntries(personalFeatures.map((feature) => [feature, false])),
  });
  const refuse = (status, error) => ({ status, payload: { ok: false, error } });
  directRoute(app, "GET", "/api/preferences", (account) => ({
    status: 200,
    payload: show(account?.userId || ""),
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  }));
  directRoute(app, "PATCH", "/api/preferences", (account, { body }) => {
    const ownerId = account?.userId || "";
    const { grants, preferences } = show(ownerId);
    const { previousGalleryViews, previousRedlibFeeds, ...patch } = body || {};
    if (
      patch.galleryViews !== undefined &&
      JSON.stringify(previousGalleryViews) !== JSON.stringify(preferences.galleryViews || [])
    )
      return refuse(
        409,
        "Saved views changed in another window. Reopen the view menu and try again.",
      );
    if (
      patch.redlibFeeds !== undefined &&
      JSON.stringify(previousRedlibFeeds) !== JSON.stringify(preferences.redlibFeeds || [])
    )
      return refuse(
        409,
        "Redlib feeds changed in another window. Try again with the current list.",
      );
    for (const feature of personalFeatures)
      if (patch[feature] !== undefined && !grants[feature])
        return refuse(400, "Your group doesn't grant that, so there is nothing to turn off.");
    try {
      saveAccountPreferences(ownerId, patch);
    } catch (error) {
      return refuse(400, error.message);
    }
    return { status: 200, payload: show(ownerId) };
  });
}
