import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import type { ImageChangeAction } from "../../shared/suggestions.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";
import { seedStyles } from "./assistant-presets.ts";
import { createPromptStyleStore } from "./prompt-styles.ts";

const store = () => createPromptStyleStore({ dataDir: temporaryFolder("studio-prompt-styles-") });

test("a folder without styles has the seed until the first save records it", () => {
  const styles = store();
  const seeded = styles.list();
  assert.deepEqual(seeded.styles, seedStyles);
  assert.equal(seeded.meta, null);
  assert.equal(fs.existsSync(styles.file), false);
  assert.deepEqual(styles.versions(), []);

  const next = seeded.styles.map((style) =>
    style.id === "concise" ? { ...style, label: "Short", enabled: false } : style,
  );
  const saved = styles.save(next, { by: "admin", baseHash: seeded.hash });
  assert.equal(saved.meta!.version, 2);
  assert.deepEqual(
    styles.versions().map(({ version, origin }) => [version, origin]),
    [
      [2, "studio"],
      [1, "seed"],
    ],
  );
  // A disabled style leaves the menu and rewrites; Custom stays last.
  assert.equal(styles.style("improve", "concise"), null);
  assert.equal(styles.usable("improve").at(-1)!.id, "custom");
  assert.equal(styles.list().styles.find((style) => style.id === "concise")!.label, "Short");
});

test("a stale edit is refused, and revert restores an earlier version as a new one", () => {
  const styles = store();
  const { styles: seed, hash } = styles.list();
  styles.save(seed.slice(1), { baseHash: hash });
  assert.throws(() => styles.save(seed, { baseHash: hash }), { status: 409 });
  const reverted = styles.revert(1, { baseHash: styles.list().hash });
  assert.equal(reverted.styles.length, seed.length);
  assert.equal(reverted.meta!.version, 3);
});

test("each kind sorts enabled labels before Custom, and the default falls back to the first style", () => {
  const styles = store();
  const { styles: seed } = styles.list();
  const enhance = seed.find((style) => style.id === "enhance");
  const rest = seed.filter((style) => style !== enhance);
  styles.save([...rest].reverse().concat({ ...enhance!, enabled: false }));
  const ids = (kind: Parameters<typeof styles.usable>[0]) =>
    styles.usable(kind).map((style) => style.id);
  assert.deepEqual(ids("improve"), [
    ...rest.filter((style) => style.kind === "improve").map((style) => style.id),
    "guide",
    "structure",
    "custom",
  ]);
  assert.deepEqual(ids("animate"), [
    "action",
    "living",
    "cinematic",
    "atmosphere",
    "reaction",
    "reveal",
    "dialogue",
    "custom",
  ]);
  assert.deepEqual(ids("change"), [
    "add-prop",
    "new-visual-treatment",
    "closer-shot",
    "new-setting",
    "new-action",
    "new-angle",
    "expression",
    "hairstyle",
    "new-outfit-and-place",
    "new-pose",
    "photographic-realism",
    "relight",
    "remove-distraction",
    "repair-detail",
    "simple-background",
    "time-season-weather",
    "wardrobe-swap",
    "wider",
  ]);
  // An ID may repeat across kinds: cinematic identifies both a rewrite style and a motion theme.
  assert.equal(styles.style("animate", "cinematic")!.label, "Motivated Camera Move");
  assert.equal(styles.defaultId(), rest[0].id);
});

test("system styles are always offered, in order before Custom, and are never stored", () => {
  const styles = store();
  fs.writeFileSync(
    styles.file,
    JSON.stringify({
      styles: [...seedStyles, { ...seedStyles[0], kind: "improve", id: "guide", enabled: false }],
    }),
  );
  const { styles: seed, hash } = styles.list();
  assert.deepEqual(
    styles
      .usable("improve")
      .slice(-3)
      .map((style) => style.id),
    ["guide", "structure", "custom"],
  );
  for (const id of ["guide", "structure"]) {
    const style = styles.style("improve", id);
    assert.ok(style);
    assert.equal(style.system, true);
    assert.ok(style.label && style.description && style.instruction);
    assert.equal(
      seed.some((entry) => entry.id === id),
      false,
    );
    assert.throws(() => styles.save([...seed, { ...style }], { baseHash: hash }), { status: 400 });
  }
});

test("a modifier is not listed as a theme, resolves by ID, and must be animate", () => {
  const styles = store();
  const { styles: seed, hash } = styles.list();
  const modifier = {
    id: "slow-burn",
    kind: "animate",
    label: "Slow Burn",
    description: "Take the whole clip slower",
    instruction: "Slow Burn. Halve every speed.",
    modifier: true,
  };
  const saved = styles.save([...seed, modifier], { baseHash: hash });
  assert.equal(saved.styles.find((style) => style.id === "slow-burn")!.modifier, true);
  assert.equal(
    styles.usable("animate").some((style) => style.id === "slow-burn"),
    false,
  );
  assert.deepEqual(
    styles.modifiers().map((style) => style.id),
    ["slow-burn"],
  );
  assert.equal(styles.style("animate", "slow-burn")!.label, "Slow Burn");
  // A change style never keeps the flag.
  const unchanged = styles.save(
    [...saved.styles, { ...modifier, id: "slow-change", kind: "change", actions: ["edit"] }],
    { baseHash: saved.hash },
  );
  assert.equal(unchanged.styles.find((style) => style.id === "slow-change")!.modifier, undefined);
});

test("change templates send a complete request for the actions they target", () => {
  const styles = store();
  const allows = (action: ImageChangeAction) =>
    styles.usable("change").filter((style) => style.actions?.includes(action));
  assert.ok(allows("edit").some(({ id }) => id === "repair-detail"));
  assert.ok(allows("recreate").some(({ id }) => id === "new-angle"));
  // Exactly one path, or none for a template that works as either.
  for (const style of styles.usable("change"))
    assert.ok(!style.actions || style.actions.length === 1, `${style.id} has one path`);
  assert.ok(
    styles.usable("change").some((style) => !style.actions),
    "a both-path template",
  );
  for (const { id, instruction } of styles.usable("change"))
    assert.ok(instruction.length <= 500, `${id} fits the change request without clipping`);
});

test("a chat draft stays AI-Drafted until approved", () => {
  const styles = store();
  const { styles: seed, hash: seedHash } = styles.list();
  const draft = styles.save(seed.slice(0, 2), { origin: "chat", aiDrafted: true });
  assert.throws(() => styles.approve({ by: "admin", baseHash: seedHash }), { status: 409 });
  assert.equal(styles.list().meta!.aiDrafted, true);
  assert.equal(styles.approve({ by: "admin", baseHash: draft.hash }).meta!.aiDrafted, false);
});

test("styles need a kind, their own IDs, a name, a brief, an instruction and one audience", () => {
  const styles = store();
  const style = {
    id: "noir",
    kind: "change",
    label: "Noir",
    description: "Hard shadows in a dark room.",
    instruction: "Noir: shadows.",
  };
  for (const bad of [
    [style, style],
    [{ ...style, kind: "other" }],
    [{ ...style, id: "custom" }],
    [{ ...style, id: "guide" }],
    [{ ...style, id: "Noir!" }],
    [{ ...style, instruction: " " }],
    [{ ...style, label: "" }],
    [{ ...style, description: " " }],
    {},
  ])
    assert.throws(() => styles.save(bad), { status: 400 });
  assert.deepEqual(styles.save([{ ...style, extra: 1 }]).styles, [
    {
      id: "noir",
      kind: "change",
      label: "Noir",
      description: "Hard shadows in a dark room.",
      instruction: "Noir: shadows.",
      enabled: true,
    },
  ]);
});
