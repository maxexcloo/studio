import {
  dreamHardCeilingKey,
  dreamLimitSettings,
  dreamOverrideKeys,
  dreamTimingSettings,
  dreamUnseenOffKey,
} from "../shared/dream.ts";
import { usageStatisticsSetting } from "../shared/usage-statistics.ts";
import { workSettings } from "../shared/work-defaults.ts";
import { dataDir } from "./data-dir.js";
import { defaultTextProfileKey, mediaDefaultProfileKeys } from "./generation-defaults.js";
import { savedDocument, writeRuntimeDocument } from "./persistence/runtime.ts";
import { workDefaults } from "./work-defaults.js";

/**
 * Settings a deployment can own. A value from the environment (compose,
 * Kubernetes, the shell) is the deployment's and locked here; one saved from
 * Settings lives in SQLite and stays editable; anything else is the default.
 * Settings show each value with its source, so nothing changes behind the
 * deployment's back and nothing saved here silently loses to it after a restart.
 */
const documentName = "settings";

export function settingSource(key) {
  const value = process.env[key];
  if (value === undefined || value === "") return { source: "default", locked: false };
  if (applied.has(key)) return { source: "studio", locked: false };
  return { source: "deployment", locked: true };
}

// A switch is 0 or 1, or unset for its default (on unless `defaultOn` is false).
const flag = (key, label, description, defaultOn = true) => ({
  key,
  label,
  description,
  kind: "flag",
  defaultOn,
});

/** Settings › Studio switches for gallery work, prompt assistance and taste. */
export const catalogueFlags = [
  flag(
    usageStatisticsSetting,
    "Collect Usage Statistics",
    "Count supported actions and wait times across this Studio.",
    false,
  ),
  flag(
    "STUDIO_FACE_CHECK",
    "Face Check",
    "Marks character results that show someone else or the character twice. Downloads about 260 MB.",
  ),
  flag(
    "STUDIO_FACE_REDO",
    "Face Redo",
    "When Face Check marks a result from the last day as drifted, Studio runs it once more with a new seed in its owner's queue, as a version of it. A redo that drifts too is not redone.",
  ),
  flag(
    "STUDIO_GALLERY_CAPTIONS",
    "Gallery Captions",
    "When Studio has time, the assistant model captions and tags new images for gallery search. Needs a model that reads images.",
  ),
  flag(
    "STUDIO_GALLERY_TITLES",
    "Gallery Titles",
    "The assistant model titles finished images and videos from their prompts, as they finish and while Studio is idle.",
  ),
  flag(
    "STUDIO_IMAGE_SEARCH",
    "Image Search",
    "Gallery search also finds images by what they show. Downloads about 690 MB.",
  ),
  flag(
    "STUDIO_NEXT_STEPS",
    "Next Steps",
    "The assistant model prepares suggestions for finished images and videos while Studio is idle. It can also write them when a menu opens or for a draft.",
  ),
  flag(
    "STUDIO_PROMPT_IDEAS",
    "Prompt Ideas",
    "The assistant offers ideas in the composer's AI menu for an empty prompt or a draft with applied cards.",
  ),
  flag(
    "STUDIO_SELF_REVIEW",
    "Self-Review",
    "While Studio is idle, the assistant model scores recent Dream project images against their project's brief. Needs a model that reads images.",
  ),
  flag(
    "STUDIO_SUGGESTED_PROMPTS",
    "Suggested Prompts",
    "While Studio is idle, the assistant model writes a prompt for uploads and other items without one, which Recreate uses.",
  ),
  flag(
    "STUDIO_TASTE_UPDATES",
    "Taste Updates",
    "The assistant model summarises an account's likes, styles and avoids after every ten likes, dislikes, Dream choices, compare votes and iterations; its Refresh on the Dream page still works.",
  ),
  flag(
    "STUDIO_GALLERY_WHILE_BUSY",
    "Run While Busy",
    "Caption, index and title the gallery even while Studio is generating, instead of waiting until it is idle.",
    false,
  ),
];

/** The default profiles Settings › Studio saves. */
export const defaultProfileKeys = [
  ...Object.values(mediaDefaultProfileKeys),
  defaultTextProfileKey,
];
const known = new Set([
  ...defaultProfileKeys,
  ...Object.values(dreamTimingSettings).map(({ key }) => key),
  ...Object.values(dreamOverrideKeys),
  ...Object.values(dreamLimitSettings).map(({ key }) => key),
  dreamHardCeilingKey,
  dreamUnseenOffKey,
  ...catalogueFlags.map((item) => item.key),
  ...Object.values(workSettings).map(({ key }) => key),
]);

let saved = {};
const applied = new Set();

/** Reads the saved settings again, as after migrate-runtime renames one. */
export function reloadDeploymentSettings() {
  for (const key of applied) delete process.env[key];
  applied.clear();
  // Keys Studio no longer saves are dropped as the document is read. Reading alone never creates
  // a database (tests import this without a data folder).
  saved = Object.fromEntries(
    Object.entries(savedDocument(dataDir, documentName) ?? {}).filter(([key]) => known.has(key)),
  );
  // Saved values fill in what the environment leaves unset; the environment always wins.
  for (const [key, value] of Object.entries(saved)) {
    if (process.env[key]) continue;
    process.env[key] = value;
    applied.add(key);
  }
}
reloadDeploymentSettings();

const flagOn = (item) => (process.env[item.key] ? process.env[item.key] !== "0" : item.defaultOn);

/** Saves a catalogue switch: its default is no saved value, so a later default change still applies. */
export function saveFlag(key, on) {
  const item = catalogueFlags.find((entry) => entry.key === key);
  return saveDeploymentSetting(key, on === item.defaultOn ? "" : on ? "1" : "0");
}

/** Whether a catalogue switch is on now (Settings saves apply at once). */
export function flagEnabled(key) {
  return flagOn(catalogueFlags.find((item) => item.key === key));
}

export function describeFlag(item) {
  return { ...item, value: flagOn(item), ...settingSource(item.key) };
}

/** Saves one deployment setting in SQLite, unless the deployment owns it; empty clears it. */
export function saveDeploymentSetting(key, value) {
  if (settingSource(key).locked)
    throw Object.assign(
      new Error("This setting comes from the deployment configuration. Change it there."),
      { status: 409 },
    );
  if (value === "" || value === null || value === undefined) {
    delete saved[key];
    delete process.env[key];
    applied.delete(key);
  } else {
    saved[key] = String(value);
    process.env[key] = saved[key];
    applied.add(key);
  }
  writeRuntimeDocument(dataDir, documentName, saved);
  return settingSource(key);
}

export function isCatalogueFlag(key) {
  return catalogueFlags.some((item) => item.key === key);
}

/** The Dream settings an administrator forces on every account; the rest stay each account's choice. */
export function dreamOverrides() {
  return Object.fromEntries(
    Object.entries(dreamOverrideKeys).flatMap(([name, key]) => {
      const value = process.env[key];
      if (!value) return [];
      return [[name, value !== "0"]];
    }),
  );
}

export function dreamTimingMinutes(name) {
  const { key, defaultValue } = dreamTimingSettings[name];
  return Number(process.env[key] || defaultValue);
}

/** The most each account may choose for each Dream amount, and whether it may turn the unseen pause off. */
export function dreamLimits() {
  const limit = ({ key, defaultValue, bound }) => {
    const value = Number(process.env[key] || NaN);
    return Number.isInteger(value) && value >= 0 ? Math.min(value, bound) : defaultValue;
  };
  return {
    dailyImages: limit(dreamLimitSettings.dailyImages),
    dailyVideos: limit(dreamLimitSettings.dailyVideos),
    pauseAfterUnseen: limit(dreamLimitSettings.pauseAfterUnseen),
    hardCeiling: process.env[dreamHardCeilingKey] === "1",
    unseenOff: process.env[dreamUnseenOffKey] === "1",
  };
}

/** Settings › Where Work Runs' values, each with where it comes from. */
export function describeWork() {
  const values = workDefaults();
  return Object.fromEntries(
    Object.entries(workSettings).map(([name, { key }]) => [
      name,
      { key, value: values[name], ...settingSource(key) },
    ]),
  );
}

export function describeDreamPolicy() {
  const overrides = dreamOverrides();
  const limits = dreamLimits();
  return Object.fromEntries([
    ...Object.entries(dreamOverrideKeys).map(([name, key]) => [
      name,
      { key, value: overrides[name] ?? null, ...settingSource(key) },
    ]),
    ...Object.entries(dreamTimingSettings).map(([name, { key }]) => [
      name,
      { key, value: dreamTimingMinutes(name), ...settingSource(key) },
    ]),
    ...Object.entries(dreamLimitSettings).map(([name, { key, bound }]) => [
      `${name}Limit`,
      { key, value: limits[name], bound, ...settingSource(key) },
    ]),
    [
      "hardCeiling",
      {
        key: dreamHardCeilingKey,
        value: limits.hardCeiling,
        ...settingSource(dreamHardCeilingKey),
      },
    ],
    [
      "unseenOff",
      { key: dreamUnseenOffKey, value: limits.unseenOff, ...settingSource(dreamUnseenOffKey) },
    ],
  ]);
}
