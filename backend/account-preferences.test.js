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

test("Animate selections follow the account, and a device cannot replace the saved selection", () => {
  let save;
  registerPreferenceRoutes({
    get() {},
    patch(_path, handler) {
      save = handler;
    },
  });
  const patch = (userId, body) => {
    let status;
    save({ studioAccount: { userId }, body }, { json: (data) => (status = data) });
    return status;
  };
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
