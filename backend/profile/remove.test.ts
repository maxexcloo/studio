import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-profile-remove-"));
process.env.STUDIO_DATA_DIR = temporary;
const { removeProfile } = await import("./remove.ts");
const { profileStore } = await import("./store.ts");
const { readEditableProfile } = await import("./editor.ts");
const { userWorkflowsDir } = await import("../generation/custom-workflows.ts");
test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

test("removing a profile keeps its history and refuses a stale hash", () => {
  const id = "image-old-comfyui";
  const text = `${JSON.stringify({ studio: { id, name: "Old", kind: "image" } }, null, 2)}\n`;
  fs.mkdirSync(userWorkflowsDir, { recursive: true });
  fs.writeFileSync(path.join(userWorkflowsDir, `${id}.json`), text);
  assert.throws(() => removeProfile(id, { baseHash: "0".repeat(64) }), { status: 409 });

  removeProfile(id, { baseHash: readEditableProfile(id).hash, by: "admin" });
  assert.throws(() => readEditableProfile(id), { status: 404 });
  const store = profileStore({ workflowsDir: userWorkflowsDir });
  assert.equal(store.known(id), true);
  assert.equal(store.version(id, store.meta(id).version!).text, text);
});
