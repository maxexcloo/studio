import { ownerIdForRequest } from "./account-ownership.js";
import { personalFeatures } from "./account-policy.js";
import {
  accountPreferences,
  checkActionSettings,
  saveAccountPreferences,
  savedPreferenceKeys,
} from "./account-preferences.js";
import { groupGrants } from "./account-store.js";
import { flagEnabled } from "./deployment-settings.js";

/**
 * Settings › Preferences: the caller's own preferences, and which personal features (LoRAs,
 * Uncensored Models) its role or group grants, which it may turn off for itself.
 */
export function registerPreferenceRoutes(app) {
  const show = (req) => {
    const ownerId = ownerIdForRequest(req);
    return {
      preferences: accountPreferences(ownerId),
      collectUsageStatistics: flagEnabled(usageStatisticsSetting),
      saved: savedPreferenceKeys(ownerId),
      grants:
        (ownerId && groupGrants(ownerId)) ||
        Object.fromEntries(personalFeatures.map((feature) => [feature, false])),
    };
  };
  app.get("/api/preferences", (req, res) => {
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.json(show(req));
  });
  app.patch("/api/preferences", (req, res) => {
    const { grants, preferences } = show(req);
    const {
      initialActionSettings,
      initialAnimateModifiers,
      previousGalleryViews,
      previousRedlibFeeds,
      ...patch
    } = req.body || {};
    if (
      initialAnimateModifiers !== undefined &&
      preferences.animateModifiers === undefined &&
      !("animateModifiers" in patch)
    )
      patch.animateModifiers = initialAnimateModifiers;
    if (initialActionSettings !== undefined && patch.actionSettings === undefined) {
      checkActionSettings(initialActionSettings);
      const missing = Object.entries(initialActionSettings).filter(
        ([name]) => !Object.hasOwn(preferences.actionSettings || {}, name),
      );
      if (missing.length) patch.actionSettings = Object.fromEntries(missing);
    }
    if (
      (initialAnimateModifiers !== undefined || initialActionSettings !== undefined) &&
      !Object.keys(patch).length
    )
      return res.json(show(req));
    if (
      patch.galleryViews !== undefined &&
      JSON.stringify(previousGalleryViews) !== JSON.stringify(preferences.galleryViews || [])
    )
      return res.status(409).json({
        ok: false,
        error: "Saved views changed in another window. Reopen the view menu and try again.",
      });
    if (
      patch.redlibFeeds !== undefined &&
      JSON.stringify(previousRedlibFeeds) !== JSON.stringify(preferences.redlibFeeds || [])
    )
      return res.status(409).json({
        ok: false,
        error: "Redlib feeds changed in another window. Try again with the current list.",
      });
    for (const feature of personalFeatures)
      if (patch[feature] !== undefined && !grants[feature])
        return res.status(400).json({
          ok: false,
          error: "Your group doesn't grant that, so there is nothing to turn off.",
        });
    saveAccountPreferences(ownerIdForRequest(req), patch);
    res.json(show(req));
  });
}
import { usageStatisticsSetting } from "../shared/usage-statistics.ts";
