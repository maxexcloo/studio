import assert from "node:assert/strict";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-account-preferences-");
const { accountPreferences, reloadAccountPreferences, saveAccountPreferences } =
  await import("./account-preferences.ts");
const { registerPreferenceRoutes } = await import("./preference-routes.ts");
const { findDirectRoute } = await import("../domain/direct-route.ts");

test("Saved gallery views follow the account and refuse malformed views", () => {
  const view = {
    id: "view-1",
    name: "Kromafine · Liked · Past Week",
    search: "",
    sort: "newest",
    filters: { model: ["Kromafine"], date: "week", rating: "liked", uploads: false },
  };
  saveAccountPreferences("alice", { galleryViews: [view] });
  reloadAccountPreferences();
  assert.deepEqual(accountPreferences("alice").galleryViews, [view]);
  assert.equal(accountPreferences("bob").galleryViews, undefined);
  for (const galleryViews of [
    [{ ...view, name: " " }],
    [{ ...view, sort: "random" }],
    [{ ...view, filters: { model: [{}] } }],
    [view, view],
  ])
    assert.throws(() => saveAccountPreferences("alice", { galleryViews }), /gallery views/);
});

/** PATCH /api/preferences as the account `userId`: its payload, with `code` when refused. */
function preferencePatch() {
  const app = {};
  registerPreferenceRoutes(app);
  const { run } = findDirectRoute(app, "PATCH", "/api/preferences")!;
  return (userId: string, body: Record<string, unknown>) => {
    const { status, payload } = run({ userId } as Parameters<typeof run>[0], {
      params: {},
      query: {},
      body,
    }) as {
      status: number;
      payload: { code?: number; error: string; preferences: ReturnType<typeof accountPreferences> };
    };
    return status === 200 ? payload : { code: status, ...payload };
  };
}

test("Animate selections follow the account", () => {
  const patch = preferencePatch();
  patch("alice", { animateModifiers: ["slow"] });
  reloadAccountPreferences();
  assert.deepEqual(accountPreferences("alice").animateModifiers, ["slow"]);
  assert.equal(accountPreferences("bob").animateModifiers, undefined);
  assert.match(patch("alice", { animateModifiers: ["slow", "slow"] }).error, /animation modifiers/);
});

test("action settings merge by control", () => {
  const patch = preferencePatch();
  const owner = "actions-account";
  patch(owner, { actionSettings: { "animate-length": 8, "animate-review": true } });
  patch(owner, { actionSettings: { "animate-review": false } });
  patch(owner, { actionSettings: { "animate-profile": null } });
  patch(owner, { actionSettings: { "upscale-engine-video": "flashvsr-plus" } });
  patch(owner, { actionSettings: { "upscale-engine-image": "kandinsky-image" } });
  reloadAccountPreferences();
  assert.deepEqual(accountPreferences(owner).actionSettings, {
    "animate-length": 8,
    "animate-profile": null,
    "animate-review": false,
    "upscale-engine-image": "kandinsky-image",
    "upscale-engine-video": "flashvsr-plus",
  });
  assert.equal(accountPreferences("bob").actionSettings, undefined);
  const refused = patch(owner, { actionSettings: { "upscale-engine-image": "flashvsr-plus" } });
  assert.deepEqual([refused.code, refused.error], [400, "Choose valid action settings."]);
});

test("Saved Redlib feeds are owner scoped and reject stale edits and unsafe paths", () => {
  const patch = preferencePatch();
  const feed = { id: "one", name: "Australia", path: "/r/australia+sydney" };
  const owner = "redlib-account";
  patch(owner, { redlibFeeds: [feed], previousRedlibFeeds: [] });
  reloadAccountPreferences();
  assert.deepEqual(accountPreferences(owner).redlibFeeds, [feed]);
  assert.equal(accountPreferences("bob").redlibFeeds, undefined);
  assert.equal(patch(owner, { redlibFeeds: [], previousRedlibFeeds: [] }).code, 409);
  assert.match(
    patch(owner, {
      redlibFeeds: [{ ...feed, path: "//outside.test" }],
      previousRedlibFeeds: [feed],
    }).error,
    /named Redlib feeds/,
  );
  assert.deepEqual(
    patch(owner, { redlibFeeds: [], previousRedlibFeeds: [feed] }).preferences.redlibFeeds,
    [],
  );
});

test("Civitai bookmarks save only browsable pages and refuse stale edits", () => {
  const patch = preferencePatch();
  const bookmark = { id: "one", name: "alice's Models", path: "/models?username=alice" };
  const owner = "civitai-account";
  patch(owner, { civitaiBookmarks: [bookmark], previousCivitaiBookmarks: [] });
  assert.deepEqual(accountPreferences(owner).civitaiBookmarks, [bookmark]);
  assert.equal(patch(owner, { civitaiBookmarks: [], previousCivitaiBookmarks: [] }).code, 409);
  for (const path of ["/models/12", "/models?username=alice&token=x", "https://civitai.com/models"])
    assert.match(
      patch(owner, {
        civitaiBookmarks: [{ ...bookmark, path }],
        previousCivitaiBookmarks: [bookmark],
      }).error,
      /Civitai bookmarks/,
    );
});
