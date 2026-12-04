import assert from "node:assert/strict";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-data-");
process.env.STUDIO_WORKERS = JSON.stringify([
  { id: "primary", url: "http://127.0.0.1:1", capabilities: ["image"] },
]);
const { createGenerationSubmission } = await import("./generation-routes.ts");

type FixtureProfile = {
  id: string;
  kind: string;
  workflow: string;
  model?: string;
  uncensored?: boolean;
};
const granted: FixtureProfile = { id: "custom:granted", kind: "image", workflow: "custom:granted" };
const other: FixtureProfile = {
  id: "custom:other",
  kind: "image",
  workflow: "custom:other",
  uncensored: true,
};
for (const profile of [granted, other]) profile.model = profile.id;
const catalogueReads: unknown[] = [];
const routes = createGenerationSubmission({
  loadComfyContext: async () => {
    throw new Error("No ComfyUI in this fixture.");
  },
  mediaModels: async (_force: boolean | undefined, options?: { wait?: unknown }) => {
    catalogueReads.push(options?.wait);
    return {
      models: {
        profiles: [granted, other],
        workers: [{ id: "primary", available: false, parked: true }],
      },
    };
  },
  comfyDownMessage: (message: string) => message,
} as unknown as Parameters<typeof createGenerationSubmission>[0]);
const artist = {
  authenticated: true,
  userId: "artist",
  role: "user",
  generationProfiles: [granted.id],
  features: { uncensoredModels: false },
};
const request = (input: Record<string, unknown>): Record<string, unknown> => ({
  prompt: "A lighthouse",
  kind: "image",
  ...input,
});

test("an ordinary account runs only the profile it is granted", async () => {
  for (const input of [
    { profileId: granted.id, workflow: other.workflow, model: granted.model },
    { profileId: granted.id, workflow: granted.workflow, model: other.model },
  ]) {
    const result = await routes.validateInput(request(input), artist);
    assert.equal(result.status, 400, JSON.stringify(input));
  }
  const input = request({ profileId: granted.id, workflow: granted.workflow, model: granted.id });
  assert.equal((await routes.validateInput(input, artist)).status, 200);
  const foreign = request({ ...input, modelName: "uncensored-checkpoint.safetensors" });
  assert.equal((await routes.validateInput(foreign, artist)).status, 200);
  assert.equal(foreign.modelName, undefined, "the profile's own checkpoint runs");
  const administrator = { authenticated: true, userId: "admin", role: "administrator" };
  const chosen = request({ ...input, modelName: "uncensored-checkpoint.safetensors" });
  assert.equal((await routes.validateInput(chosen, administrator)).status, 200);
  assert.equal(chosen.modelName, "uncensored-checkpoint.safetensors");
  assert.deepEqual(catalogueReads, [false, false, false, false, false]);
});
