import { type Preferences, galleryWorkOptions } from "../../shared/account-preferences.ts";
import { validActionSetting } from "../../shared/action-settings.ts";
import { maxModifiers } from "../../shared/animate.ts";
import { appearanceChoices } from "../../shared/appearance.ts";
import { isCivitaiBookmark, maxCivitaiBookmarks } from "../../shared/civitai.ts";
import { gallerySortLabels } from "../../shared/gallery-sort.ts";
import { isRedlibFeedPath, maxRedlibFeeds } from "../../shared/redlib.ts";
import { maxTasteGuidance, tasteAreas } from "../../shared/taste.ts";
import { isObject } from "../domain/values.ts";
import { dataDir } from "../persistence/data-dir.ts";
import {
  deleteRuntimeDocument,
  readRuntimeDocument,
  writeRuntimeDocument,
} from "../persistence/runtime.ts";

/**
 * Each account's own preferences, the `preferences:<account id>` document in studio.sqlite
 * (`preferences:` in single-user mode). LoRAs and Uncensored Models only narrow what the
 * account's group grants (account-policy.ts); they start on wherever the group grants them. Uncensored Models also lets prompt writing word what it offers explicitly.
 * Where work runs and how new work starts are Studio's, not an account's (generation-defaults.ts).
 * `galleryWork` is which unfinished
 * work the gallery shows: none (unsaved), work in progress, or queued work too (gallery/routes.ts). `appearance` holds the header's Appearance
 * settings (shared/appearance.ts). `galleryViews` are the gallery's saved views, each a name with
 * the search, filters and sort it restores (frontend gallery/savedViews.ts). `redlibFeeds` and
 * `civitaiBookmarks` are the creators, subreddits and searches saved in Browse Reddit and Browse Civitai. `tasteAreas` says, per
 * area of Settings › Taste › Where Taste Applies, whether it uses the account's taste and the
 * guidance sent with its work (shared/taste.ts). Keys Studio no longer knows are dropped as the document is read.
 */
const preferenceDefaults = Object.freeze({
  loras: true,
  tileCaptions: false,
  uncensoredModels: true,
});
/** Preferences that take one of a few values rather than on or off; they have no default. */
const preferenceChoices = Object.freeze({
  galleryWork: galleryWorkOptions,
});
const known = (key: string) =>
  Object.hasOwn(preferenceDefaults, key) ||
  Object.hasOwn(preferenceChoices, key) ||
  key === "actionSettings" ||
  key === "animateModifiers" ||
  key === "appearance" ||
  key === "civitaiBookmarks" ||
  key === "galleryViews" ||
  key === "redlibFeeds" ||
  key === "tasteAreas";
const cache = new Map<string, Partial<Preferences>>();
const documentName = (ownerId: string) => `preferences:${ownerId}`;

const maxGalleryViews = 30;
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;
/** A saved view's filters: lists of values, a choice or an on/off filter, as the gallery sends them. */
const viewFilter = (value: unknown) =>
  typeof value === "boolean" ||
  text(value, 40) ||
  (Array.isArray(value) && value.length <= 50 && value.every((item) => text(item, 200)));
const galleryView = (view: unknown) =>
  isObject(view) &&
  text(view.id, 64) &&
  view.id !== "" &&
  text(view.name, 80) &&
  view.name.trim() !== "" &&
  text(view.search, 200) &&
  Object.hasOwn(gallerySortLabels, view.sort as string) &&
  view.filters !== null &&
  typeof view.filters === "object" &&
  Object.values(view.filters).every(viewFilter);

/** The values the account has saved, without defaults. */
function saved(ownerId = "") {
  const previous = cache.get(ownerId);
  if (previous) return previous;
  const value = readRuntimeDocument(dataDir, documentName(ownerId)) ?? {};
  const preferences: Partial<Preferences> = Object.fromEntries(
    Object.entries(value).filter(([key]) => known(key)),
  );
  cache.set(ownerId, preferences);
  return preferences;
}

export function accountPreferences(ownerId = ""): Preferences {
  return { ...preferenceDefaults, ...saved(ownerId) };
}

/** Which preferences the account has saved, so a value carried over from a device never replaces one. */
export const savedPreferenceKeys = (ownerId = "") => Object.keys(saved(ownerId));

function checkActionSettings(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.entries(value).every(([name, setting]) => validActionSetting(name, setting))
  )
    throw new Error("Choose valid action settings.");
}

export function saveAccountPreferences(ownerId: string, patch: Record<string, unknown>) {
  const entries = Object.entries(patch || {});
  if (!entries.length) throw new Error("Choose a preference to change.");
  for (const [key, value] of entries) {
    const choices = preferenceChoices[key as keyof typeof preferenceChoices];
    if (choices) {
      if (!choices.some((choice) => choice === value))
        throw new Error(`Set ${key} to ${choices.join(", ")}.`);
      continue;
    }
    if (key === "actionSettings") {
      checkActionSettings(value);
      continue;
    }
    if (key === "animateModifiers") {
      if (
        !Array.isArray(value) ||
        value.length > maxModifiers ||
        new Set(value).size !== value.length ||
        !value.every((id) => typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(id))
      )
        throw new Error(`Choose up to ${maxModifiers} animation modifiers.`);
      continue;
    }
    if (key === "appearance") {
      const settings = Object.entries(value && typeof value === "object" ? value : { value });
      for (const [setting, choice] of settings)
        if (
          !Object.hasOwn(appearanceChoices, setting) ||
          !appearanceChoices[setting as keyof typeof appearanceChoices].some(
            (value) => value === choice,
          )
        )
          throw new Error(`Set appearance ${setting} to one of its choices.`);
      continue;
    }
    if (key === "civitaiBookmarks") {
      if (
        !Array.isArray(value) ||
        value.length > maxCivitaiBookmarks ||
        !value.every(isCivitaiBookmark) ||
        new Set(value.map(({ id }) => id)).size !== value.length
      )
        throw new Error(`Save up to ${maxCivitaiBookmarks} Civitai bookmarks.`);
      continue;
    }
    if (key === "galleryViews") {
      if (
        !Array.isArray(value) ||
        value.length > maxGalleryViews ||
        !value.every(galleryView) ||
        new Set(value.map((view) => view.id)).size !== value.length
      )
        throw new Error(`Save up to ${maxGalleryViews} named gallery views.`);
      continue;
    }
    if (key === "redlibFeeds") {
      if (
        !Array.isArray(value) ||
        value.length > maxRedlibFeeds ||
        !value.every(
          (feed) =>
            feed &&
            text(feed.id, 64) &&
            feed.id !== "" &&
            text(feed.name, 80) &&
            feed.name.trim() !== "" &&
            isRedlibFeedPath(feed.path) &&
            Object.keys(feed).length === 3,
        ) ||
        new Set(value.map(({ id }) => id)).size !== value.length
      )
        throw new Error(`Save up to ${maxRedlibFeeds} named Redlib feeds.`);
      continue;
    }
    if (key === "tasteAreas") {
      const areas = Object.entries(value && typeof value === "object" ? value : { value });
      if (
        !areas.every(
          ([area, setting]) =>
            tasteAreas.some((name) => name === area) &&
            setting &&
            typeof setting === "object" &&
            Object.entries(setting).every(([field, choice]) =>
              field === "taste"
                ? typeof choice === "boolean"
                : field === "guidance" &&
                  typeof choice === "string" &&
                  choice.length <= maxTasteGuidance,
            ),
        )
      )
        throw new Error(
          `Set tasteAreas to each area's taste switch and guidance of up to ${maxTasteGuidance} characters.`,
        );
      continue;
    }
    if (!known(key)) throw new Error(`Unknown preference ${key}.`);
    if (typeof value !== "boolean") throw new Error(`Set ${key} to true or false.`);
  }
  // Setting a preference to null restores its default.
  const current = saved(ownerId);
  const next: Partial<Preferences> = Object.fromEntries(
    Object.entries({ ...current, ...patch }).filter(([, value]) => value !== null),
  );
  if (patch.actionSettings)
    next.actionSettings = {
      ...current.actionSettings,
      ...(patch.actionSettings as Preferences["actionSettings"]),
    };
  writeRuntimeDocument(dataDir, documentName(ownerId), next);
  cache.set(ownerId, next);
  return accountPreferences(ownerId);
}

/** Reads every account's preferences afresh, after a migration rewrote them. */
export const reloadAccountPreferences = () => cache.clear();

/** A deleted account's preferences go with it. */
export function forgetAccountPreferences(ownerId: string) {
  deleteRuntimeDocument(dataDir, documentName(ownerId));
  cache.delete(ownerId);
}
