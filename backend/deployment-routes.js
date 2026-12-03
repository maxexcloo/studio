import {
  dreamHardCeilingKey,
  dreamLimitSettings,
  dreamOverrideKeys,
  dreamSettingError,
  dreamTimingSettings,
  maxDreamIdleMinutes,
} from "../shared/dream.ts";
import { workSettings } from "../shared/work-defaults.ts";
import { deploymentTextModel, textModels } from "./assistant-routes.js";
import {
  catalogueFlags,
  defaultProfileKeys,
  describeDreamPolicy,
  describeFlag,
  describeWork,
  isCatalogueFlag,
  saveDeploymentSetting,
  saveFlag,
  settingSource,
} from "./deployment-settings.js";
import { directRoute } from "./domain/direct-route.ts";
import { defaultTextProfileKey, mediaDefaultProfileKeys } from "./domain/generation-defaults.ts";
import { adminRefusal } from "./route-access.js";
import { workSettingError } from "./work-defaults.js";

const refuse = (error) => ({ status: 400, payload: { error } });
const saved = (payload) => ({ status: 200, payload: { ok: true, ...payload } });

/** Saves one setting as `{ status, payload }`, refusing a value the setting can't take. */
function save(key, value) {
  const timing = Object.values(dreamTimingSettings).find((setting) => setting.key === key);
  if (timing) {
    if (!Number.isInteger(value) || value < 0 || value > maxDreamIdleMinutes)
      return refuse(`Set the delay to a whole number from 0 to ${maxDreamIdleMinutes}.`);
    saveDeploymentSetting(key, value === timing.defaultValue ? "" : value);
    return saved({ dream: describeDreamPolicy() });
  }
  const limit = Object.values(dreamLimitSettings).find((setting) => setting.key === key);
  if (limit) {
    if (!Number.isInteger(value) || value < 0 || value > limit.bound)
      return refuse(`Set the limit to a whole number from 0 to ${limit.bound}.`);
    saveDeploymentSetting(key, value === limit.defaultValue ? "" : value);
    return saved({ dream: describeDreamPolicy() });
  }
  if (key === dreamHardCeilingKey) {
    if (typeof value !== "boolean") return refuse("Choose on or off.");
    saveDeploymentSetting(key, value ? "1" : "");
    return saved({ dream: describeDreamPolicy() });
  }
  const dreamKey = Object.keys(dreamOverrideKeys).find((name) => dreamOverrideKeys[name] === key);
  if (dreamKey) {
    // null leaves the setting to each account.
    const error = value === null ? "" : dreamSettingError(dreamKey, value);
    if (error) return refuse(error);
    saveDeploymentSetting(key, typeof value === "boolean" ? (value ? "1" : "0") : value);
    return saved({ dream: describeDreamPolicy() });
  }
  const workName = Object.keys(workSettings).find((name) => workSettings[name].key === key);
  if (workName) {
    // null clears it: a profile's own default applies, or Local for Dream.
    const error = value === null ? "" : workSettingError(workName, value);
    if (error) return refuse(error);
    saveDeploymentSetting(key, value === null ? "" : value);
    return saved({ work: describeWork() });
  }
  if (isCatalogueFlag(key)) {
    if (typeof value !== "boolean") return refuse("Choose on or off.");
    return saved({ setting: { ...saveFlag(key, value), key } });
  }
  if (defaultProfileKeys.includes(key)) {
    const id = String(value || "").trim();
    if (id.length > 256 || /[\r\n]/.test(id)) return refuse("Choose a valid model.");
    if (
      key === defaultTextProfileKey &&
      id &&
      !/^(cloud|local)\/[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(id)
    )
      return refuse("Choose a valid text model.");
    return saved({ setting: { ...saveDeploymentSetting(key, id), key } });
  }
  return refuse("That setting cannot be changed here.");
}

/**
 * Settings › Studio, Dream and Where Work Runs, which MCP's settings tool shares (mcp/admin.js).
 * `mediaModels` and `unavailableModels` are model/catalogue.js's; `assistantEngine` is the prompt
 * assistant, or undefined without one.
 */
export function registerDeploymentRoutes(
  app,
  { assistantEngine, mediaModels, unavailableModels, workloadModels = () => [] },
) {
  /**
   * What the deployment decides, for Settings: each value with its source
   * (the deployment, saved from Settings, or the default) and whether it is locked.
   */
  directRoute(app, "GET", "/api/settings/deployment", async (account) => {
    const refusal = adminRefusal(account);
    if (refusal) return refusal;
    const models = await mediaModels(false)
      .then((result) => result.models)
      .catch(() => unavailableModels());
    const profiles = (models.profiles || []).map((profile) => ({
      id: profile.id,
      label: profile.displayName || profile.label || profile.id,
      kind: profile.kind,
      ready: profile.ready !== false,
    }));
    const defaultFor = (key, effective) => ({
      key,
      configured: process.env[key] || "",
      effective: effective || "",
      ...settingSource(key),
    });
    const text = await deploymentTextModel({ engine: assistantEngine });
    return {
      status: 200,
      headers: { "Cache-Control": "no-store" },
      payload: {
        ok: true,
        defaults: {
          edit: defaultFor(mediaDefaultProfileKeys.edit, models.defaults?.editModel),
          image: defaultFor(mediaDefaultProfileKeys.image, models.defaults?.imageModel),
          video: defaultFor(mediaDefaultProfileKeys.video, models.defaults?.videoModel),
          text: defaultFor(defaultTextProfileKey, text),
          textModels: assistantEngine ? await textModels(assistantEngine, workloadModels()) : [],
          profiles,
        },
        catalogue: catalogueFlags.map(describeFlag),
        dream: describeDreamPolicy(),
        work: describeWork(),
      },
    };
  });

  directRoute(app, "POST", "/api/settings/deployment", (account, { body }) => {
    const refusal = adminRefusal(account);
    if (refusal) return refusal;
    try {
      return save(String(body?.key || ""), body?.value);
    } catch (error) {
      // A setting the deployment configures refuses with 409 (saveDeploymentSetting).
      if (!error.status) throw error;
      return { status: error.status || 400, payload: { error: error.message } };
    }
  });
}
