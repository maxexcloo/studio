import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-mcp-result-links-runtime-");
const { McpMedia } = await import("./media.ts");

test("result links are sealed, reveal no account or job, and earlier signed links still open", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-result-links-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const media = new McpMedia({
    dataDir,
    publicUrl: "https://studio.example.test",
    signingKey: "fixture-signing-key",
  });
  media.rows.setJobOwner("job-secret-42", "account-private-7");
  const result = {
    audience: media.publicUrl,
    owner: "account-private-7",
    jobId: "job-secret-42",
    index: 0,
  };
  const token = media.links.seal("v2", result);
  assert.match(token, /^v2\./);
  for (const part of token.split(".").slice(1)) {
    const decoded = Buffer.from(part, "base64url").toString("latin1");
    assert.equal(decoded.includes("account-private-7") || decoded.includes("job-secret-42"), false);
  }
  assert.deepEqual(media.links.claims(token), result);
  assert.notEqual(media.links.seal("v2", result), token, "each link has its own nonce");

  const legacyPayload = Buffer.from(JSON.stringify(result)).toString("base64url");
  const legacy = `${legacyPayload}.${crypto.createHmac("sha256", "fixture-signing-key").update(legacyPayload).digest("hex")}`;
  assert.equal(media.links.claims(legacy).jobId, "job-secret-42");

  const other = new McpMedia({
    dataDir: fs.mkdtempSync(path.join(dataDir, "other-")),
    publicUrl: "https://studio.example.test",
    signingKey: "another-key",
  });
  other.rows.setJobOwner("job-secret-42", "account-private-7");
  assert.throws(() => other.links.claims(token), /Invalid result link/);
});

test("a failed job's result says what went wrong, a Radiance LoRA refusal word for word", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-result-failure-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const media = new McpMedia({
    dataDir,
    publicUrl: "https://studio.example.test",
    signingKey: "fixture-signing-key",
  });
  media.rows.setJobOwner("job-lora-1", "account-7");
  const refusal =
    "loras: none of the adapters' modules is a module of this model (zimage_style.safetensors)";
  media.job = async () => ({
    status: "failed",
    error: refusal,
    failure: { title: "A LoRA doesn't fit this model", summary: refusal },
  });
  const result = await media.result("account-7", "job-lora-1");
  const words = result.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
  assert.match(
    words,
    /failed: loras: none of the adapters' modules is a module of this model \(zimage_style\.safetensors\)/,
  );
  assert.match(words, /Do not resubmit/);
});

test("a recovered video with an indexed gallery record keeps its MCP outputs", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-status-recovered-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const answers: Record<string, Record<string, unknown>> = {
    "/api/jobs/job-fl20": {
      status: "done",
      kind: "video",
      outputs: [{ url: "/comfy/view?filename=fl20.mp4" }],
    },
    // As job-recovery.ts now restores it: the tile's index kept.
    "/api/gallery/jobs/job-fl20": {
      items: [
        {
          jobId: "job-fl20",
          index: 0,
          status: "done",
          type: "video",
          url: "/comfy/view?filename=fl20.mp4&subfolder=&type=output",
        },
      ],
    },
  };
  const domainRequest: NonNullable<
    ConstructorParameters<typeof McpMedia>[0]["domainRequest"]
  > = async (_method, route) => ({
    status: 200,
    payload: answers[new URL(route, "http://localhost").pathname],
  });
  const media = new McpMedia({
    dataDir,
    publicUrl: "https://studio.example.test",
    signingKey: "fixture-signing-key",
    domainRequest,
  });
  media.rows.setJobOwner("job-fl20", "account-7");
  const job = await media.job("account-7", "job-fl20");
  assert.equal(job.status, "done");
  assert.equal(job.outputs?.length, 1);
  assert.match(job.outputs![0].url!, /fl20\.mp4/);
});
