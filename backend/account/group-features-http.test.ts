import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { startStudio } from "../fixtures/studio-process.ts";

// A member of a group saved without Dream or Prompt Assistant settings, as groups were before they
// existed, and a member of a group that turns both off.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studio-group-features-"));
let studio: Awaited<ReturnType<typeof startStudio>>;
const cookies: Record<string, string | undefined> = { member: "", limited: "" };

async function call(
  route: string,
  { method = "GET", body, cookie = "" }: { method?: string; body?: unknown; cookie?: string } = {},
) {
  const response = await fetch(studio.url + route, {
    method,
    headers: { "content-type": "application/json", cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const next = response.headers.getSetCookie().find((value) => value.startsWith("studio_account="));
  return { status: response.status, body: await response.json(), cookie: next?.split(";")[0] };
}

before(async () => {
  studio = await startStudio({
    STUDIO_DATA_DIR: directory,
    STUDIO_MULTI_USER: "1",
    STUDIO_WORKERS: "[]",
  });
  const { cookie: admin } = await call("/api/accounts/bootstrap", {
    method: "POST",
    body: { username: "administrator", password: "fixture administrator password" },
  });
  for (const group of [
    { id: "plain", name: "Plain", allModels: true },
    {
      id: "limited",
      name: "Limited",
      allModels: true,
      features: { dream: false, promptAssistant: false },
    },
  ]) {
    const saved = await call("/api/accounts/profiles", {
      method: "POST",
      cookie: admin,
      body: group,
    });
    assert.equal(saved.status, 200, saved.body.error);
  }
  for (const [name, group] of [
    ["member", "plain"],
    ["limited", "limited"],
  ]) {
    const username = `${name}@example.com`;
    const password = `fixture ${name} password`;
    const created = await call("/api/accounts/users", {
      method: "POST",
      cookie: admin,
      body: { username, password, accessProfileId: group },
    });
    assert.equal(created.status, 201, created.body.error);
    cookies[name] = (
      await call("/api/accounts/sign-in", { method: "POST", body: { username, password } })
    ).cookie;
  }
});

after(async () => {
  await studio?.stop();
  fs.rmSync(directory, { recursive: true, force: true });
});

test("Dream is on unless the account's group turns it off", { timeout: 30_000 }, async () => {
  assert.equal((await call("/api/dream", { cookie: cookies.member })).status, 200);
  const refused = await call("/api/dream", { cookie: cookies.limited });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, "Dream is off for this account.");
});

test(
  "Prompt Assistant is on unless the account's group turns it off, at every assistant route",
  { timeout: 30_000 },
  async () => {
    const off = "The prompt assistant is off for this account.";
    // This fixture has no assistant gateway, so a member with the feature gets "not configured".
    const rewrite = { profileId: "any", prompt: "A lighthouse" };
    const member = await call("/api/assistant/rewrite", {
      method: "POST",
      cookie: cookies.member,
      body: rewrite,
    });
    assert.deepEqual(
      [member.status, member.body.error],
      [503, "The prompt assistant is not configured."],
    );
    for (const route of ["rewrite", "animate", "negative", "loras"]) {
      const refused = await call(`/api/assistant/${route}`, {
        method: "POST",
        cookie: cookies.limited,
        body: rewrite,
      });
      assert.deepEqual([route, refused.status, refused.body.error], [route, 403, off]);
    }
    assert.equal((await call("/api/assistant", { cookie: cookies.limited })).body.available, false);
    const ideas = { surface: "composer", kind: "image" };
    const allowed = await call("/api/suggestions", {
      method: "POST",
      cookie: cookies.member,
      body: ideas,
    });
    assert.equal(allowed.status, 200);
    const refused = await call("/api/suggestions", {
      method: "POST",
      cookie: cookies.limited,
      body: ideas,
    });
    assert.deepEqual([refused.status, refused.body.error], [403, off]);
    const inspect = (cookie: string | undefined) =>
      call("/api/suggestions/inspect", { method: "POST", cookie, body: {} });
    const allowedInspect = await inspect(cookies.member);
    assert.deepEqual(
      [allowedInspect.status, allowedInspect.body.error],
      [400, "Choose an image result."],
    );
    const refusedInspect = await inspect(cookies.limited);
    assert.deepEqual([refusedInspect.status, refusedInspect.body.error], [403, off]);
  },
);

test(
  "an ordinary account's workflow list leaves out every account's last use",
  { timeout: 30_000 },
  async () => {
    const { status, body } = await call("/api/workflows", { cookie: cookies.member });
    assert.equal(status, 200);
    assert.ok(body.workflows.length);
    assert.equal(body.preferences, undefined);
    assert.ok(body.workflows.every((item: object) => !("lastUsedAt" in item)));
  },
);
