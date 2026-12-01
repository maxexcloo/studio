import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { accountOutputSubfolder } from "./account-ownership.js";
import { closeRuntimeDatabase, runtimeDatabase } from "./persistence/runtime.ts";

test(
  "character, outfit and scene cards belong to their account, hold its own images and follow the Characters grant",
  { timeout: 30_000 },
  async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studio-characters-http-"));
    const child = fork(fileURLToPath(new URL("./index.js", import.meta.url)), [], {
      env: {
        PATH: process.env.PATH,
        PORT: "0",
        HOST: "127.0.0.1",
        STUDIO_ENV_FILE: "/dev/null",
        STUDIO_DATA_DIR: directory,
        STUDIO_IMAGE_SEARCH: "0",
        STUDIO_MULTI_USER: "1",
        STUDIO_WORKERS: "[]",
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    t.after(async () => {
      const stopped = child.exitCode === null ? once(child, "exit") : undefined;
      child.kill("SIGTERM");
      await stopped;
      closeRuntimeDatabase(directory);
      fs.rmSync(directory, { recursive: true, force: true });
    });
    const [ready] = await Promise.race([
      once(child, "message"),
      once(child, "exit").then(() => {
        throw new Error("The fixture exited before readiness.");
      }),
    ]);
    const base = ready.url.replace("localhost", "127.0.0.1");
    async function call(route, { method = "GET", body, cookie = "" } = {}) {
      const response = await fetch(base + route, {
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
    const cookies = {};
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
    const upload = async (cookie, background) => {
      const form = new FormData();
      const bytes = await sharp({ create: { width: 16, height: 16, channels: 3, background } })
        .png()
        .toBuffer();
      form.append("image", new Blob([bytes], { type: "image/png" }), "face.png");
      const response = await fetch(base + "/api/reference-assets/upload", {
        method: "POST",
        headers: { cookie, "X-Studio": "1" },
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
      body: { ...card, age: 40, job: "Ranger", backstory: "Patrols the woods." },
    });
    assert.equal(created.status, 201, created.body.error);
    const { id } = created.body.character;
    assert.deepEqual(
      created.body.character.references.map((asset) => asset.id),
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
    // A character keeps its age and story; one waiting on its portrait may have no image.
    const pending = await call("/api/characters", {
      method: "POST",
      cookie: cookies.artist,
      body: {
        ...card,
        name: "Ivo",
        referenceIds: [],
        age: 16,
        likes: "rain",
        portrait: { jobId: "job-ivo" },
      },
    });
    assert.equal(pending.status, 201, pending.body.error);
    assert.deepEqual(
      [pending.body.character.age, pending.body.character.likes, pending.body.character.portrait],
      [16, "rain", { jobId: "job-ivo", status: "making" }],
    );
    const pendingRoute = `/api/characters/${pending.body.character.id}`;
    const completed = await call(pendingRoute, {
      method: "PUT",
      cookie: cookies.artist,
      body: { name: "Ivo", description: card.description, referenceIds: [front.id] },
    });
    assert.equal(completed.status, 200, completed.body.error);
    assert.equal(completed.body.character.portrait, undefined);

    // A text-only edit opened before the portrait arrived leaves the newly saved image in place.
    const renamed = await call(pendingRoute, {
      method: "PUT",
      cookie: cookies.artist,
      body: { name: "Ivo Vale", description: card.description },
    });
    assert.equal(renamed.status, 200, renamed.body.error);
    assert.deepEqual(
      [renamed.body.character.name, renamed.body.character.referenceIds],
      ["Ivo Vale", [front.id]],
    );
    const emptied = await call(pendingRoute, {
      method: "PUT",
      cookie: cookies.artist,
      body: { name: "Ivo Vale", description: card.description, referenceIds: [] },
    });
    assert.equal(emptied.status, 400);
    await call(pendingRoute, { method: "DELETE", cookie: cookies.artist });
    // A story naming a child's age is kept as given; one over its limit is refused.
    const childhood = await call("/api/characters", {
      method: "POST",
      cookie: cookies.artist,
      body: { ...card, name: "Kit", backstory: "a 15 year old runaway" },
    });
    assert.equal(childhood.status, 201, childhood.body.error);
    assert.equal(childhood.body.character.backstory, "a 15 year old runaway");
    await call(`/api/characters/${childhood.body.character.id}`, {
      method: "DELETE",
      cookie: cookies.artist,
    });
    assert.equal(
      (
        await call("/api/characters", {
          method: "POST",
          cookie: cookies.artist,
          body: { ...card, name: "Kit", job: "x".repeat(501) },
        })
      ).status,
      400,
    );
    const updated = await call(`/api/characters/${id}`, {
      method: "PUT",
      cookie: cookies.artist,
      body: { ...card, name: "Mara the Ranger", referenceIds: [side.id] },
    });
    assert.equal(updated.status, 200);
    assert.deepEqual(
      [updated.body.character.age, updated.body.character.job, updated.body.character.backstory],
      [40, "Ranger", "Patrols the woods."],
    );
    const cleared = await call(`/api/characters/${id}`, {
      method: "PUT",
      cookie: cookies.artist,
      body: { ...card, name: "Mara the Ranger", referenceIds: [side.id], job: "" },
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.character.job, undefined);
    assert.equal(cleared.body.character.backstory, "Patrols the woods.");
    const listed = (await call("/api/characters", { cookie: cookies.artist })).body.characters;
    assert.deepEqual(
      listed.map((item) => [item.name, item.referenceIds]),
      [["Mara the Ranger", [side.id]]],
    );
    // Outfits and scenes need a description; an outfit takes at most one image.
    const outfit = await call("/api/outfits", {
      method: "POST",
      cookie: cookies.artist,
      body: { name: "Raincoat", description: "a yellow raincoat and black rubber boots" },
    });
    assert.equal(outfit.status, 201, outfit.body.error);
    assert.match(outfit.body.outfit.id, /^out-/);
    for (const body of [
      { name: "Bare", description: "" },
      { name: "Two", description: "a gala gown", referenceIds: [front.id, side.id] },
    ])
      assert.equal(
        (await call("/api/outfits", { method: "POST", cookie: cookies.artist, body })).status,
        400,
      );
    const scene = await call("/api/scenes", {
      method: "POST",
      cookie: cookies.artist,
      body: { name: "Harbour", description: "a foggy harbour at dawn", referenceIds: [front.id] },
    });
    assert.equal(scene.status, 201, scene.body.error);
    for (const [kind, noun, saved] of [
      ["characters", "character", updated.body.character],
      ["outfits", "outfit", outfit.body.outfit],
      ["scenes", "scene", scene.body.scene],
    ]) {
      const route = `/api/${kind}/${saved.id}`;
      const rate = (rating, cookie = cookies.artist) =>
        call(route, { method: "PATCH", cookie, body: { rating } });
      assert.equal(saved.rating, null);
      assert.equal((await rate("liked", cookies.other)).status, 404);
      assert.equal((await rate("liked", cookies.limited)).status, 403);
      assert.equal((await rate(1)).status, 400);
      for (const rating of ["liked", "disliked", "liked", null]) {
        const result = await rate(rating);
        assert.equal(result.status, 200, result.body.error);
        const [listed] = (await call(`/api/${kind}`, { cookie: cookies.artist })).body[kind];
        for (const item of [result.body[noun], listed]) {
          assert.equal(item.rating, rating);
          assert.deepEqual(
            [item.id, item.name, item.description, item.referenceIds, item.createdAt],
            [saved.id, saved.name, saved.description, saved.referenceIds, saved.createdAt],
          );
        }
        if (rating === "liked") {
          const edited = await call(route, { method: "PUT", cookie: cookies.artist, body: saved });
          assert.equal(edited.body[noun].rating, "liked");
        }
      }
    }
    assert.deepEqual(
      (await call("/api/scenes", { cookie: cookies.artist })).body.scenes.map((item) => [
        item.name,
        item.references.length,
      ]),
      [["Harbour", 1]],
    );
    // A scene keeps its layout and approved angles, each angle's image one of its own.
    const sceneRoute = `/api/scenes/${scene.body.scene.id}`;
    const angles = [
      { name: "Entrance", camera: "From the pier, looking out to sea", referenceId: front.id },
      { name: "Lighthouse", camera: "From the lighthouse, looking back at the boats" },
    ];
    const angled = await call(sceneRoute, {
      method: "PUT",
      cookie: cookies.artist,
      body: {
        ...scene.body.scene,
        referenceIds: [front.id, side.id],
        layout: "Boats moored on the left, lighthouse at the far end of the pier",
        angles,
      },
    });
    assert.equal(angled.status, 200, angled.body.error);
    assert.deepEqual(angled.body.scene.angles, angles);
    for (const wrong of [
      [{ name: "Foreign", camera: "Overhead", referenceId: "elsewhere" }],
      [angles[0], { ...angles[1], name: "entrance" }],
    ])
      assert.equal(
        (
          await call(sceneRoute, {
            method: "PUT",
            cookie: cookies.artist,
            body: { ...angled.body.scene, angles: wrong },
          })
        ).status,
        400,
      );
    // Left out, both stay; an angle loses an image the scene no longer has.
    const trimmed = await call(sceneRoute, {
      method: "PUT",
      cookie: cookies.artist,
      body: { name: "Harbour", description: "a foggy harbour at dawn", referenceIds: [side.id] },
    });
    assert.deepEqual(
      [trimmed.body.scene.layout, trimmed.body.scene.angles],
      [angled.body.scene.layout, [{ name: "Entrance", camera: angles[0].camera }, angles[1]]],
    );
    // Cards are per account, and a group without Characters is refused.
    assert.deepEqual(
      (await call("/api/characters", { cookie: cookies.other })).body.characters,
      [],
    );
    const foreign = await call(`/api/characters/${id}`, {
      method: "DELETE",
      cookie: cookies.other,
    });
    assert.equal(foreign.status, 404, foreign.body.error);
    assert.deepEqual((await call("/api/outfits", { cookie: cookies.other })).body.outfits, []);
    for (const route of ["/api/characters", "/api/scenes"]) {
      const limited = await call(route, { cookie: cookies.limited });
      assert.deepEqual(
        [limited.status, limited.body.error],
        [403, "Cards are off for this account."],
      );
    }

    await t.test(
      "Library Inbox reviews only visible owned generations with explicit or inferred card context",
      async () => {
        const artist = cookies.artist;
        const other = cookies.other;
        const outfits = async () => (await call("/api/outfits", { cookie: artist })).body.outfits;
        const managedOutfits = await outfits();
        const owner = async (cookie) =>
          (await call("/api/accounts/me", { cookie })).body.account.id;
        const artistId = await owner(artist);
        const otherId = await owner(other);
        const db = runtimeDatabase(directory);
        const put = db.prepare("REPLACE INTO studio_gallery (key, value) VALUES (?, ?)");
        const bytes = await sharp({
          create: { width: 16, height: 16, channels: 3, background: "red" },
        })
          .png()
          .toBuffer();
        const seed = (id, fields, file = true) => {
          const filename = `${id}.png`;
          const ownerId = fields.ownerId || artistId;
          const subfolder = `${accountOutputSubfolder(ownerId)}/inbox-fixture/${id}`;
          const folder = path.join(directory, "media", subfolder);
          fs.mkdirSync(folder, { recursive: true });
          if (file) fs.writeFileSync(path.join(folder, filename), bytes);
          const url = `/comfy/view?${new URLSearchParams({ filename, subfolder, type: "media" })}`;
          put.run(
            url,
            JSON.stringify({
              id,
              jobId: id,
              type: "image",
              status: "done",
              createdAt: new Date().toISOString(),
              ownerId,
              url,
              ...fields,
            }),
          );
        };
        const named = (name, description = "Suggested description") => ({ name, description });
        const chat = (context) => ({ resultSet: { id: "chat", title: "Chat", context } });
        const unseen = { state: "unseen", cardContext: { scene: named("Garden") } };
        const context = {
          character: named("Eli"),
          outfit: named("Blue Wool"),
          scene: named("HARBOUR"),
        };
        seed("named-image", chat(context));
        seed("deduplicated-image", chat({ outfit: named("blue  wool") }));
        seed("unseen-dream", { dream: unseen });
        seed("other-image", { ...chat({ scene: named("Other Scene") }), ownerId: otherId });
        seed("failed-image", { ...chat({ scene: named("Failed") }), status: "failed" });
        seed("disliked-image", { ...chat({ scene: named("Disliked") }), rating: "disliked" });
        seed("missing-image", chat({ scene: named("Missing") }), false);
        seed("uploaded-image", { ...chat({ scene: named("Upload") }), uploaded: true });
        seed("video", { ...chat({ scene: named("Video") }), type: "video" });
        seed("no-context", { prompt: "A person in a garden" });

        const inbox = async (cookie = artist) => {
          const result = await call("/api/card-inbox", { cookie });
          assert.equal(result.status, 200, result.body.error);
          return result.body.suggestions;
        };
        const review = (suggestion, action, cookie = artist, fields = {}) =>
          call(`/api/card-inbox/${suggestion.id}/${action}`, {
            method: "POST",
            cookie,
            body: { sourceId: suggestion.source.id, ...fields },
          });
        const suggestions = await inbox();
        assert.deepEqual(suggestions.map(({ kind }) => kind).sort(), ["characters", "outfits"]);
        assert.deepEqual(
          (await inbox(other)).map(({ name }) => name),
          ["Other Scene"],
        );
        assert.equal((await call("/api/card-inbox", { cookie: cookies.limited })).status, 403);
        const character = suggestions.find(({ kind }) => kind === "characters");
        const source = await call(`/api/gallery/items/${character.source.id}`, { cookie: artist });
        assert.equal(source.status, 200, source.body.error);
        assert.equal((await review(character, "accept", other)).status, 404);
        assert.equal((await review(character, "dismiss", other)).status, 404);
        for (let retry = 0; retry < 2; retry++) {
          const accepted = await review(character, "accept", artist, {
            name: "Eli the Sailor",
            description: "Weathered sailor with short hair",
          });
          assert.equal(accepted.status, 200, accepted.body.error);
        }
        const cards = (await call("/api/characters", { cookie: artist })).body.characters;
        assert.equal(cards.length, 2);
        const accepted = cards.find((item) => item.name === "Eli the Sailor");
        assert.equal(accepted.description, "Weathered sailor with short hair");
        assert.equal(accepted.references[0].galleryItemId, character.source.id);
        const suggestedOutfit = suggestions.find(({ kind }) => kind === "outfits");
        assert.equal(
          (await review(suggestedOutfit, "accept", artist, { name: "RAINCOAT" })).status,
          400,
        );
        assert.equal((await review(suggestedOutfit, "dismiss")).status, 200);
        assert.equal((await review(suggestedOutfit, "accept")).status, 409);
        seed("another-outfit", chat({ outfit: named("BLUE WOOL") }));
        seed("unseen-dream", { dream: { ...unseen, state: "kept" } });
        const [garden, ...rest] = await inbox();
        assert.equal(garden.name, "Garden");
        assert.deepEqual(rest, []);
        seed("unseen-dream", { dream: { ...unseen, state: "discarded" } });
        assert.equal((await review(garden, "accept")).status, 404);
        assert.deepEqual(await inbox(), []);
        assert.deepEqual(await outfits(), managedOutfits);
        assert.equal(
          (await call(`/api/characters/${accepted.id}`, { method: "DELETE", cookie: artist }))
            .status,
          200,
        );
        assert.deepEqual(await inbox(), []);

        const proposed = (name, evidence = "A fur collar and brass buttons") => ({
          name,
          description: "A dark double-breasted coat with a fur collar and brass buttons.",
          evidence,
        });
        const proposedOutfit = proposed("Brass-Button Greatcoat");
        const proposedCharacter = {
          name: "Copper Bob",
          description: "A round face with a short copper bob and straight bangs.",
          evidence: "Copper hair frames a round face",
        };
        const proposedScene = {
          name: "Brick Signal Box",
          description: "A narrow brick building with a glazed upper floor beside railway points.",
          evidence: "Railway points run beside the brick base",
        };
        seed("inferred", {
          cardSuggestions: {
            character: proposedCharacter,
            outfit: proposedOutfit,
            scene: proposedScene,
          },
        });
        seed("inferred-again", {
          cardSuggestions: {
            outfit: { ...proposedOutfit, name: "brass-button   GREATCOAT" },
          },
        });
        seed("declared", chat({ scene: named(proposedScene.name, "An explicitly named setting") }));
        seed("inferred-generic", { cardSuggestions: { character: proposed("A Person") } });
        seed("inferred-missing", { cardSuggestions: { scene: proposed("Missing Steps") } }, false);
        seed("inferred-foreign", {
          ownerId: otherId,
          cardSuggestions: { outfit: proposed("Velvet Riding Coat") },
        });
        seed("inferred-limited", {
          ownerId: await owner(cookies.limited),
          cardSuggestions: { outfit: proposed("Silk Riding Coat") },
        });
        const proposals = await inbox();
        assert.deepEqual(proposals.map(({ kind, provenance }) => [kind, provenance]).sort(), [
          ["characters", "inferred"],
          ["outfits", "inferred"],
          ["scenes", "explicit"],
        ]);
        const [declared] = proposals;
        assert.equal(declared.description, "An explicitly named setting");
        const inferredCharacter = proposals.find(({ kind }) => kind === "characters");
        assert.equal(inferredCharacter.evidence, proposedCharacter.evidence);
        assert.equal(inferredCharacter.source.id, "inferred");
        assert.equal(
          (await review({ ...declared, source: inferredCharacter.source }, "accept")).status,
          404,
        );
        assert.deepEqual(
          (await inbox(other)).map(({ name }) => name),
          ["Other Scene", "Velvet Riding Coat"],
        );
        assert.equal((await call("/api/card-inbox", { cookie: cookies.limited })).status, 403);
        assert.equal((await review(inferredCharacter, "accept", other)).status, 404);
        assert.equal((await review(inferredCharacter, "dismiss", other)).status, 404);
        assert.equal((await call("/api/characters", { cookie: artist })).body.characters.length, 1);
        assert.equal((await review(inferredCharacter, "accept")).status, 200);
        const created = (await call("/api/characters", { cookie: artist })).body.characters.find(
          ({ name }) => name === proposedCharacter.name,
        );
        assert.equal(created.references[0].galleryItemId, "inferred");
        const inferredOutfit = proposals.find(({ kind }) => kind === "outfits");
        assert.equal((await review(inferredOutfit, "dismiss")).status, 200);
        assert.deepEqual(
          (await inbox()).map(({ id }) => id),
          [declared.id],
        );
        assert.equal(
          (await call(`/api/characters/${created.id}`, { method: "DELETE", cookie: artist }))
            .status,
          200,
        );
      },
    );

    // A deleted gallery image drops out of the card rather than breaking it.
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
