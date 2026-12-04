import assert from "node:assert/strict";
import test from "node:test";

import { enforceMultiUserRequest } from "./multi-user-gate.ts";

function call(
  path: string,
  account: { userId: string; role: string } | null = null,
  method = "GET",
) {
  const res = {
    headers: {} as Record<string, string>,
    statusCode: 200,
    body: null as unknown,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  let continued = false;
  enforceMultiUserRequest(
    { path, method } as Parameters<typeof enforceMultiUserRequest>[0],
    res as unknown as Parameters<typeof enforceMultiUserRequest>[1],
    () => {
      continued = true;
    },
    { accountForRequest: () => account },
  );
  return { res, continued };
}

test("account mode requires identity on loopback and exposes only sign-in/bootstrap routes", () => {
  const anonymous = call("/api/gallery");
  assert.equal(anonymous.res.statusCode, 401);
  assert.equal(anonymous.res.headers["X-Studio-Sign-In"], "1");
  assert.equal(call("/api/accounts/status").continued, true);
  assert.equal(call("/api/accounts/bootstrap").continued, true);
  // Container liveness and readiness probes carry no account.
  assert.equal(call("/api/ping").continued, true);
  assert.equal(call("/api/ready").continued, true);
});

test("ordinary accounts reach only reviewed owner-scoped routes; administrators reach everything", () => {
  const user = { userId: "user", role: "user" };
  for (const [method, path] of [
    ["GET", "/api/gallery"],
    ["GET", "/api/gallery/collections"],
    ["GET", "/api/gallery/filters"],
    ["POST", "/api/gallery/delete"],
    ["POST", "/api/gallery/recreate"],
    ["POST", "/api/gallery/video-edit"],
    ["POST", "/api/gallery/import/link"],
    ["POST", "/api/gallery/import/reddit/inspect"],
    ["POST", "/api/gallery/import/reddit/status"],
    ["POST", "/api/sessions"],
    ["GET", "/api/sessions/abc-1"],
    ["POST", "/api/sessions/abc-1/generations"],
    ["POST", "/api/generate"],
    ["GET", "/api/jobs/abc-1"],
    ["POST", "/api/jobs/abc-1/cancel"],
    ["GET", "/api/reference-assets/a1/thumbnail"],
    ["POST", "/api/reference-assets/upload"],
    ["POST", "/api/reference-assets/from-gallery"],
    ["GET", "/api/loras/library"],
    ["GET", "/api/services/status"],
    ["GET", "/comfy/view"],
    ["HEAD", "/comfy/thumb"],
    ["POST", "/api/accounts/mcp-token/revoke"],
    ["POST", "/api/suggestions"],
    ["POST", "/api/suggestions/inspect"],
    ["POST", "/api/dream/reset-limit"],
    // Settings › Taste.
    ["GET", "/api/taste"],
    ["PUT", "/api/taste"],
    ["GET", "/api/dream/keep-rates"],
    ["GET", "/api/dream/week"],
    ["GET", "/api/dream/notes"],
    ["GET", "/api/chat-choices"],
    ["DELETE", "/api/chat-choices"],
    // A project's sheet pages its results and detaches its chats.
    ["GET", "/api/dream/projects/p-1/results"],
    ["POST", "/api/dream/projects/attach"],
    ["PATCH", "/api/preferences"],
    ["POST", "/api/queue/pause"],
    ["POST", "/api/queue/abc-1/move"],
    ["POST", "/api/queue/abc-1/clear"],
    ["POST", "/api/queue/groups/set%3Aabc-1/pause"],
    ["POST", "/api/queue/groups/dream:video/resume"],
    ["POST", "/api/queue/clear-failed"],
    ["GET", "/api/presets"],
    ["GET", "/api/presets/123/thumbnail"],
  ])
    assert.equal(call(path, user, method).continued, true, `${method} ${path}`);
  for (const [method, path] of [
    ["POST", "/api/library/imports"],
    ["POST", "/api/library/imports/image"],
    ["GET", "/api/library/imports"],
    ["POST", "/api/presets"],
    ["DELETE", "/api/presets/123"],
    ["POST", "/api/models/downloads"],
    ["GET", "/api/accounts/admin"],
    ["POST", "/api/accounts/users"],
    ["GET", "/api/gallery/owners"],
    ["DELETE", "/api/gallery/owners/abc-1"],
    ["POST", "/comfy/prompt"],
    ["GET", "/comfy/history"],
    ["GET", "/api/logs"],
    ["GET", "/api/providers/text-credits"],
    ["POST", "/api/runtime/restart"],
    ["POST", "/api/runtime/workloads/radiance/cancel-queue"],
    ["POST", "/api/queue/pause-all"],
    ["POST", "/api/queue/groups/set%3Aabc-1/pause-all"],
  ]) {
    const denied = call(path, user, method);
    assert.equal(denied.continued, false, `${method} ${path}`);
    assert.equal(denied.res.statusCode, 403, `${method} ${path}`);
  }
  assert.equal(
    call("/comfy/prompt", { userId: "admin", role: "administrator" }, "POST").continued,
    true,
  );
});
