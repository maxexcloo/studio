import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { Deployment } from "../../shared/deployment.ts";
import { dreamTimingSettings, maxDreamIdleMinutes } from "../../shared/dream.ts";
import { readRuntimeDocument, writeRuntimeDocument } from "../persistence/runtime.ts";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-deployment-settings-"));
process.env.STUDIO_DATA_DIR = temporary;
// Account mode, so the routes refuse what isn't an administrator's.
process.env.STUDIO_MULTI_USER = "1";
process.env.STUDIO_DEFAULT_IMAGE_PROFILE = "deployment-profile";
delete process.env.STUDIO_GALLERY_CAPTIONS;
delete process.env.STUDIO_IMAGE_SEARCH;
delete process.env.STUDIO_SELF_REVIEW;
delete process.env.STUDIO_RETIRED_SETTING;
delete process.env.STUDIO_DEFAULT_TEXT_PROFILE;
writeRuntimeDocument(temporary, "settings", {
  STUDIO_GALLERY_CAPTIONS: "0",
  STUDIO_DEFAULT_IMAGE_PROFILE: "saved-profile",
  STUDIO_RETIRED_SETTING: "old",
});
const settings = await import("./deployment-settings.ts");
test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

test("values report their source, only deployment values are locked and retired keys drop", () => {
  assert.equal(process.env.STUDIO_RETIRED_SETTING, undefined);
  assert.deepEqual(settings.settingSource("STUDIO_DEFAULT_IMAGE_PROFILE"), {
    source: "deployment",
    locked: true,
  });
  assert.equal(process.env.STUDIO_DEFAULT_IMAGE_PROFILE, "deployment-profile");
  assert.deepEqual(settings.settingSource("STUDIO_GALLERY_CAPTIONS"), {
    source: "studio",
    locked: false,
  });
  assert.equal(settings.flagEnabled("STUDIO_GALLERY_CAPTIONS"), false);
  assert.deepEqual(settings.settingSource("STUDIO_IMAGE_SEARCH"), {
    source: "default",
    locked: false,
  });
  assert.equal(settings.flagEnabled("STUDIO_IMAGE_SEARCH"), true, "Image Search starts on");
});

test("a switch saves only when it differs from its default", () => {
  settings.saveFlag("STUDIO_SELF_REVIEW", false);
  assert.equal(settings.flagEnabled("STUDIO_SELF_REVIEW"), false);
  settings.saveFlag("STUDIO_SELF_REVIEW", true);
  assert.equal(settings.flagEnabled("STUDIO_SELF_REVIEW"), true);
  assert.equal(
    (readRuntimeDocument(temporary, "settings") as Record<string, string>).STUDIO_SELF_REVIEW,
    undefined,
  );
});

test("saving writes SQLite, refuses deployment values and clears back to the default", () => {
  assert.throws(
    () => settings.saveDeploymentSetting("STUDIO_DEFAULT_IMAGE_PROFILE", "other"),
    /deployment configuration/,
  );
  assert.deepEqual(settings.saveDeploymentSetting("STUDIO_DEFAULT_VIDEO_PROFILE", "video-1"), {
    source: "studio",
    locked: false,
  });
  assert.equal(
    (readRuntimeDocument(temporary, "settings") as Record<string, string>)
      .STUDIO_DEFAULT_VIDEO_PROFILE,
    "video-1",
  );
  assert.deepEqual(settings.saveDeploymentSetting("STUDIO_DEFAULT_VIDEO_PROFILE", ""), {
    source: "default",
    locked: false,
  });
  assert.equal(process.env.STUDIO_DEFAULT_VIDEO_PROFILE, undefined);
  // A value the deployment overrides stays saved for when it stops setting one.
  assert.deepEqual(readRuntimeDocument(temporary, "settings"), {
    STUDIO_GALLERY_CAPTIONS: "0",
    STUDIO_DEFAULT_IMAGE_PROFILE: "saved-profile",
  });
});

test("Dream overrides force only what is set, off included, and deployment locks apply", () => {
  assert.deepEqual(settings.dreamOverrides(), {});
  settings.saveDeploymentSetting("STUDIO_DREAM_OVERRIDE_ENABLED", "0");
  assert.deepEqual(settings.dreamOverrides(), { enabled: false });
  assert.equal(settings.describeDreamPolicy().enabled.source, "studio");
  settings.saveDeploymentSetting("STUDIO_DREAM_OVERRIDE_ENABLED", "");
  assert.equal(settings.describeDreamPolicy().enabled.value, null);
  process.env.STUDIO_DREAM_OVERRIDE_ENABLED = "1";
  try {
    assert.equal(settings.describeDreamPolicy().enabled.locked, true);
    assert.equal(settings.dreamOverrides().enabled, true);
    assert.throws(() => settings.saveDeploymentSetting("STUDIO_DREAM_OVERRIDE_ENABLED", "0"), {
      status: 409,
    });
  } finally {
    delete process.env.STUDIO_DREAM_OVERRIDE_ENABLED;
  }
});

test("Generation administration validates and applies Dream overrides and the default text profile", async () => {
  const { promptWriter } = await import("../account/account-policy.ts");
  const { createAssistant } = await import("../prompting/assistant.ts");
  const { registerDeploymentRoutes } = await import("./deployment-routes.ts");
  type LocalText = NonNullable<NonNullable<Parameters<typeof createAssistant>[1]>["localText"]>;
  let local: Awaited<ReturnType<LocalText>> = null;
  const assistantEngine = createAssistant(process.env, {
    resolveSettings: () => ({
      root: "http://gateway.invalid",
      endpoint: "http://gateway.invalid/v1/chat/completions",
      key: "",
      cloud: "cloud/auto",
      uncensoredCloud: "cloud/uncensored",
    }),
    fetchImpl: async () =>
      Response.json({
        data: [{ id: "cloud/auto" }, { id: "local/auto" }, { id: "local/flux-pup" }],
      }),
    localText: async () => local,
  });
  const handlers: Record<string, (request: object, response: object) => unknown> = {};
  registerDeploymentRoutes(
    {
      get: (path: string, handler: (request: object, response: object) => unknown) => {
        handlers[`GET ${path}`] = handler;
      },
      post: (path: string, handler: (request: object, response: object) => unknown) => {
        handlers[`POST ${path}`] = handler;
      },
    },
    {
      assistantEngine,
      mediaModels: async () => ({ models: { profiles: [] } }),
      unavailableModels: () => ({}),
      workloadModels: () => ["local/text-default"],
    },
  );
  try {
    const request = async (method: string, body?: object, account = { role: "administrator" }) => {
      const response = {
        statusCode: 200,
        body: undefined as unknown as Deployment,
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        set() {},
        json(payload: Deployment) {
          this.body = payload;
        },
      };
      await handlers[`${method} /api/settings/deployment`](
        { body, studioAccount: account },
        response,
      );
      return response;
    };
    for (const method of ["GET", "POST"]) {
      for (const account of [
        { role: "user" },
        { role: "administrator", credential: "mcp-token" },
      ]) {
        assert.equal(
          (await request(method, { key: "STUDIO_DREAM_OVERRIDE_ENABLED", value: true }, account))
            .statusCode,
          403,
        );
      }
    }
    for (const [key, value] of [
      ["STUDIO_DREAM_VIDEO_BACKEND", "auto"],
      ["STUDIO_VIDEO_SECONDS", 7],
    ]) {
      assert.equal((await request("POST", { key, value })).statusCode, 400);
    }
    // Where Work Runs is Studio's: Dream's video side and the one Video Length.
    const saved = await request("POST", { key: "STUDIO_DREAM_VIDEO_BACKEND", value: "cloud" });
    assert.equal(saved.body.work.dreamVideoBackend.value, "cloud");
    await request("POST", { key: "STUDIO_VIDEO_SECONDS", value: 8 });
    const read = await request("GET");
    assert.equal(read.body.work.dreamVideoBackend.value, "cloud");
    assert.equal(read.body.work.videoSeconds.value, 8);
    const cleared = await request("POST", { key: "STUDIO_DREAM_VIDEO_BACKEND", value: null });
    assert.equal(cleared.body.work.dreamVideoBackend.value, "local");
    await request("POST", { key: "STUDIO_VIDEO_SECONDS", value: null });

    for (const [name, { key, defaultValue }] of Object.entries(dreamTimingSettings)) {
      const timing = name as keyof typeof dreamTimingSettings;
      assert.equal(read.body.dream[timing].value, defaultValue);
      const value = defaultValue ? 0 : 8;
      assert.equal((await request("POST", { key, value }, { role: "user" })).statusCode, 403);
      assert.equal(
        (await request("POST", { key, value: maxDreamIdleMinutes + 1 })).statusCode,
        400,
      );
      assert.equal((await request("POST", { key, value })).body.dream[timing].value, value);
      assert.equal(settings.dreamTimingMinutes(timing), value);
      assert.equal(
        (readRuntimeDocument(temporary, "settings") as Record<string, string>)[key],
        String(value),
      );
      await request("POST", { key, value: defaultValue });
      assert.equal(
        (readRuntimeDocument(temporary, "settings") as Record<string, string>)[key],
        undefined,
      );
    }

    const key = "STUDIO_DEFAULT_TEXT_PROFILE";
    assert.deepEqual((await request("GET")).body.defaults.textModels, [
      "cloud/auto",
      "local/auto",
      "local/text-default",
    ]);
    assert.equal((await request("POST", { key, value: "image-model" })).statusCode, 400);
    assert.equal((await request("POST", { key, value: "local/text-default" })).statusCode, 200);
    assert.equal((await request("GET")).body.defaults.text.configured, "local/text-default");
    assert.equal(
      (readRuntimeDocument(temporary, "settings") as Record<string, string>)[key],
      "local/text-default",
    );

    // The default text model decides the side text runs on, for everyone.
    const model = () => assistantEngine!.model("rewrite", false, promptWriter(undefined));
    local = { model: "local/auto", vision: false };
    assert.equal(await model(), "local/text-default");
    await request("POST", { key, value: "cloud/text-default" });
    assert.equal(await model(), "cloud/text-default");
    await request("POST", { key, value: "" });
    assert.equal((await request("GET")).body.defaults.text.configured, "");
    assert.equal(await model(), "cloud/uncensored");
  } finally {
    if (process.env.STUDIO_DEFAULT_TEXT_PROFILE)
      settings.saveDeploymentSetting("STUDIO_DEFAULT_TEXT_PROFILE", "");
  }
});
