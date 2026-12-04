import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import sharp from "sharp";

import { startStudio } from "../fixtures/studio-process.ts";
import { closeRuntimeDatabase } from "../persistence/runtime.ts";

test(
  "characters belong to their account, hold its own images and follow the Characters grant",
  { timeout: 30_000 },
  async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studio-characters-http-"));
    let studio: Awaited<ReturnType<typeof startStudio>>;
    t.after(async () => {
      await studio?.stop();
      closeRuntimeDatabase(directory);
      fs.rmSync(directory, { recursive: true, force: true });
    });
    studio = await startStudio({
      STUDIO_DATA_DIR: directory,
      STUDIO_MULTI_USER: "1",
      STUDIO_WORKERS: "[]",
    });

    async function call(
      route: string,
      {
        method = "GET",
        body,
        cookie = "",
      }: { method?: string; body?: unknown; cookie?: string } = {},
    ) {
      const response = await fetch(studio.url + route, {
        method,
        headers: { "content-type": "application/json", "X-Studio": "1", cookie },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const next = response.headers
        .getSetCookie()
        .find((value) => value.startsWith("studio_account="));
      return { status: response.status, body: await response.json(), cookie: next?.split(";")[0] };
    }
    const { cookie: admin } = await call("/api/accounts/bootstrap", {
      method: "POST",
      body: { username: "administrator", password: "fixture administrator password" },
    });
    for (const group of [
      { id: "plain", name: "Plain", allModels: true },
      { id: "limited", name: "Limited", allModels: true, features: { characters: false } },
    ])
      assert.equal(
        (await call("/api/accounts/profiles", { method: "POST", cookie: admin, body: group }))
          .status,
        200,
      );
    const cookies: Record<string, string | undefined> = {};
    for (const [name, group] of [
      ["artist", "plain"],
      ["other", "plain"],
      ["limited", "limited"],
    ]) {
      const credentials = { username: name, password: `fixture ${name} password` };
      await call("/api/accounts/users", {
        method: "POST",
        cookie: admin,
        body: { ...credentials, accessProfileId: group },
      });
      cookies[name] = (
        await call("/api/accounts/sign-in", { method: "POST", body: credentials })
      ).cookie;
    }
    const upload = async (cookie: string | undefined, background: string) => {
      const form = new FormData();
      const bytes = await sharp({ create: { width: 16, height: 16, channels: 3, background } })
        .png()
        .toBuffer();
      form.append("image", new Blob([bytes], { type: "image/png" }), "face.png");
      const response = await fetch(studio.url + "/api/reference-assets/upload", {
        method: "POST",
        headers: { cookie: cookie!, "X-Studio": "1" },
        body: form,
      });
      return (await response.json()).asset;
    };
    const front = await upload(cookies.artist, "red");
    const side = await upload(cookies.artist, "green");
    const theirs = await upload(cookies.other, "blue");
    const card = {
      name: "Mara",
      description: "red-haired ranger, green cloak, scar over left eye",
      referenceIds: [front.id, side.id],
    };
    const created = await call("/api/characters", {
      method: "POST",
      cookie: cookies.artist,
      body: card,
    });
    assert.equal(created.status, 201, created.body.error);
    const { id } = created.body.character;
    assert.deepEqual(
      created.body.character.references.map((asset: { id: string }) => asset.id),
      [front.id, side.id],
    );
    // Another account's image, none, or more than four are refused.
    for (const referenceIds of [[theirs.id], [], [front.id, side.id, "a", "b", "c"]]) {
      const refused = await call("/api/characters", {
        method: "POST",
        cookie: cookies.artist,
        body: { ...card, referenceIds },
      });
      assert.equal(refused.status, 400);
    }
    const updated = await call(`/api/characters/${id}`, {
      method: "PUT",
      cookie: cookies.artist,
      body: { ...card, name: "Mara the Ranger", referenceIds: [side.id] },
    });
    assert.equal(updated.status, 200);
    const listed = (await call("/api/characters", { cookie: cookies.artist })).body.characters;
    assert.deepEqual(
      listed.map((item: { name: string; referenceIds: string[] }) => [
        item.name,
        item.referenceIds,
      ]),
      [["Mara the Ranger", [side.id]]],
    );
    // Characters are per account, and a group without Characters is refused.
    assert.deepEqual(
      (await call("/api/characters", { cookie: cookies.other })).body.characters,
      [],
    );
    const foreign = await call(`/api/characters/${id}`, {
      method: "DELETE",
      cookie: cookies.other,
    });
    assert.equal(foreign.status, 404, foreign.body.error);
    const limited = await call("/api/characters", { cookie: cookies.limited });
    assert.deepEqual(
      [limited.status, limited.body.error],
      [403, "People are off for this account."],
    );

    // A deleted gallery image drops out of the character rather than breaking it.
    await call("/api/gallery/delete", {
      method: "POST",
      body: { ids: [side.galleryItemId] },
      cookie: cookies.artist,
    });
    const [kept] = (await call("/api/characters", { cookie: cookies.artist })).body.characters;
    assert.deepEqual([kept.references.length, kept.missing], [0, 1]);
    assert.equal(
      (await call(`/api/characters/${id}`, { method: "DELETE", cookie: cookies.artist })).status,
      200,
    );
    assert.deepEqual(
      (await call("/api/characters", { cookie: cookies.artist })).body.characters,
      [],
    );
  },
);
