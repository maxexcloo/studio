import assert from "node:assert/strict";
import test from "node:test";

import { temporaryFolder } from "./fixtures/temporary.js";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-account-preferences-");
const { accountPreferences, reloadAccountPreferences, saveAccountPreferences } =
  await import("./account-preferences.js");
const { registerPreferenceRoutes } = await import("./preference-routes.js");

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

function preferencePatch() {
  let save;
  registerPreferenceRoutes({
    get() {},
    patch(_path, handler) {
      save = handler;
    },
  });
  return (userId, body) => {
    let status;
    save(
      { studioAccount: { userId }, body },
      {
        json: (data) => (status = data),
        status: (code) => ({ json: (data) => (status = { code, ...data }) }),
      },
    );
    return status;
  };
}

test("Animate selections follow the account, and a device cannot replace the saved selection", () => {
  const patch = preferencePatch();
  assert.deepEqual(
    patch("alice", { initialAnimateModifiers: ["slow"] }).preferences.animateModifiers,
    ["slow"],
  );
  patch("alice", { animateModifiers: [] });
  reloadAccountPreferences();
  assert.deepEqual(
    patch("alice", { initialAnimateModifiers: ["slow"] }).preferences.animateModifiers,
    [],
  );
  assert.equal(accountPreferences("bob").animateModifiers, undefined);
  assert.throws(
    () => patch("alice", { animateModifiers: ["slow", "slow"] }),
    /animation modifiers/,
  );
});

test("action settings merge by control and stale devices cannot change saved choices", () => {
  const patch = preferencePatch();
  const owner = "actions-account";
  patch(owner, { initialActionSettings: { "animate-length": 8, "animate-review": true } });
  patch(owner, { actionSettings: { "animate-review": false } });
  patch(owner, { actionSettings: { "animate-profile": null } });
  patch(owner, { actionSettings: { "upscale-engine-video": "flashvsr-plus" } });
  patch(owner, { actionSettings: { "upscale-engine-image": "kandinsky-image" } });
  reloadAccountPreferences();
  assert.deepEqual(
    patch(owner, {
      initialActionSettings: {
        "animate-length": 10,
        "animate-profile": "wan",
        "animate-review": true,
        "upscale-quality": "high",
      },
    }).preferences.actionSettings,
    {
      "animate-length": 8,
      "animate-profile": null,
      "animate-review": false,
      "upscale-engine-image": "kandinsky-image",
      "upscale-engine-video": "flashvsr-plus",
      "upscale-quality": "high",
    },
  );
  assert.equal(accountPreferences("bob").actionSettings, undefined);
  assert.throws(
    () => patch(owner, { actionSettings: { "upscale-engine-image": "flashvsr-plus" } }),
    /valid action settings/,
  );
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
  assert.throws(
    () =>
      patch(owner, {
        redlibFeeds: [{ ...feed, path: "//outside.test" }],
        previousRedlibFeeds: [feed],
      }),
    /named Redlib feeds/,
  );
  assert.deepEqual(
    patch(owner, { redlibFeeds: [], previousRedlibFeeds: [feed] }).preferences.redlibFeeds,
    [],
  );
});
