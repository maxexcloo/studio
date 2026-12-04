import type { Deployment } from "../../shared/deployment.ts";
import {
  type DreamOverride,
  dreamHardCeilingKey,
  dreamLimitSettings,
  dreamOverrideKeys,
  dreamSettingError,
  dreamTimingSettings,
  maxDreamIdleMinutes,
} from "../../shared/dream.ts";
import { workSettings } from "../../shared/work-defaults.ts";
import { directRoute } from "../domain/direct-route.ts";
import {
  defaultTextProfileKey,
  mediaDefaultProfileKeys,
  workSettingError,
} from "../domain/generation-defaults.ts";
import { adminRefusal } from "../http/route-access.ts";
import { deploymentTextModel, textModels } from "../prompting/assistant-routes.ts";
import type { createAssistant } from "../prompting/assistant.ts";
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
} from "./deployment-settings.ts";

const refuse = (error: string) => ({ status: 400, payload: { error } });
const saved = (payload: Record<string, unknown>) => ({
  status: 200,
  payload: { ok: true, ...payload },
});

/** Saves one setting as `{ status, payload }`, refusing a value the setting can't take. */
function save(key: string, value: unknown) {
  const timing = Object.values(dreamTimingSettings).find((setting) => setting.key === key);
  if (timing) {
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > maxDreamIdleMinutes
    )
      return refuse(`Set the delay to a whole number from 0 to ${maxDreamIdleMinutes}.`);
    saveDeploymentSetting(key, value === timing.defaultValue ? "" : value);
    return saved({ dream: describeDreamPolicy() });
  }
  const limit = Object.values(dreamLimitSettings).find((setting) => setting.key === key);
  if (limit) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > limit.bound)
      return refuse(`Set the limit to a whole number from 0 to ${limit.bound}.`);
    saveDeploymentSetting(key, value === limit.defaultValue ? "" : value);
    return saved({ dream: describeDreamPolicy() });
  }
  if (key === dreamHardCeilingKey) {
    if (typeof value !== "boolean") return refuse("Choose on or off.");
    saveDeploymentSetting(key, value ? "1" : "");
    return saved({ dream: describeDreamPolicy() });
  }
  const dreamKey = (Object.keys(dreamOverrideKeys) as DreamOverride[]).find(
    (name) => dreamOverrideKeys[name] === key,
  );
  if (dreamKey) {
    // null leaves the setting to each account.
    const error = value === null ? "" : dreamSettingError(dreamKey, value);
    if (error) return refuse(error);
    saveDeploymentSetting(key, value === null ? "" : value ? "1" : "0");
    return saved({ dream: describeDreamPolicy() });
  }
  const workName = (Object.keys(workSettings) as (keyof typeof workSettings)[]).find(
    (name) => workSettings[name].key === key,
  );
  if (workName) {
    // null clears it: a profile's own default applies, or Local for Dream.
    const choice =
      value === null ? "" : workSettings[workName].choices.find((option) => option === value);
    if (choice === undefined) return refuse(workSettingError(workName, value));
    saveDeploymentSetting(key, choice);
    return saved({ work: describeWork() });
  }
  if (isCatalogueFlag(key)) {
    if (typeof value !== "boolean") return refuse("Choose on or off.");
    return saved({ setting: { ...saveFlag(key, value), key } });
  }
  if (defaultProfileKeys.some((name) => name === key)) {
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

type CatalogueDefaults = {
  profiles?: {
    id: string;
    displayName?: string;
    label?: string;
    kind: "image" | "video";
    ready?: boolean;
  }[];
  defaults?: Partial<Record<"editModel" | "imageModel" | "videoModel", string | null>>;
};

type DeploymentSources = {
  assistantEngine?: Pick<
    NonNullable<ReturnType<typeof createAssistant>>,
    "model" | "listModels"
  > | null;
  mediaModels: (force: boolean) => Promise<{ models: CatalogueDefaults }>;
  unavailableModels: () => CatalogueDefaults;
  workloadModels?: () => string[];
};

/**
 * Settings › Studio, Dream and Where Work Runs, which MCP's settings tool shares (mcp/admin.ts).
 * `mediaModels` and `unavailableModels` are model/catalogue.ts's; `assistantEngine` is the prompt
 * assistant, or undefined without one.
 */
export function registerDeploymentRoutes(
  app: object,
  { assistantEngine, mediaModels, unavailableModels, workloadModels = () => [] }: DeploymentSources,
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
    const defaultFor = (key: string, effective: string | null | undefined) => ({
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
      } satisfies Deployment & { ok: true },
    };
  });

  directRoute(app, "POST", "/api/settings/deployment", (account, { body }) => {
    const refusal = adminRefusal(account);
    if (refusal) return refusal;
    try {
      return save(String(body?.key || ""), body?.value);
    } catch (error) {
      // A setting the deployment configures refuses with 409 (saveDeploymentSetting).
      const refusal = error as Error & { status?: number };
      if (!refusal.status) throw error;
      return { status: refusal.status, payload: { error: refusal.message } };
    }
  });
}
